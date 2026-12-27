import express from "express";
import cors from "cors";
import { z } from "zod";
import type { SQLInputValue } from "node:sqlite";
import { auth } from "./middleware/auth.js";
import { SESSION_COOKIE_NAME, evalToken, login, revokeSession, signup } from "./services/auth.js";
import { db } from "./data/db.js";
import * as commerce from "./services/commerce.js";
import { activeBudgetFor, budgetSummaryFor, getConversationContext } from "./services/conversation.js";
import { mountMcp } from "./mcp.js";
import { addRecommendedDish, clearAgentConversation, processMessage, showRestaurantMenu } from "./services/agent.js";

export function createApp() {
  const app=express();
  const allowedOrigins=(process.env.FRONTEND_URL||"http://localhost:5173").split(",").map(value=>value.trim());
  app.use(cors({origin:(origin,callback)=>callback(null,!origin||allowedOrigins.includes(origin)),credentials:true}));
  app.use(express.json({limit:"1mb"}));
  if(process.env.NODE_ENV==="production"){
    app.use((req,res,next)=>{
      const startedAt=Date.now();
      res.once("finish",()=>console.info(JSON.stringify({
        event:"http_request",method:req.method,status:res.statusCode,duration_ms:Date.now()-startedAt
      })));
      next();
    });
  }

  const cookieOptions={
    httpOnly:true,
    secure:process.env.NODE_ENV==="production",
    sameSite:(process.env.NODE_ENV==="production"?"none":"lax") as "none"|"lax",
    path:"/",
    maxAge:7*24*60*60*1000
  };
  const signupSchema=z.object({
    name:z.string().trim().min(2).max(100),
    email:z.string().trim().email().max(254),
    password:z.string().min(8).max(128),
    confirm_password:z.string().max(128),
    city:z.string().trim().min(1).max(100),
    address:z.string().trim().min(5).max(300)
  }).refine(body=>body.password===body.confirm_password,{path:["confirm_password"],message:"Passwords do not match"});
  const profileSchema=z.object({
    name:z.string().trim().min(2).max(100).optional(),
    email:z.string().trim().email().max(254).optional(),
    diet:z.enum(["veg","jain","eggetarian","nonveg"]).optional(),
    allergens:z.array(z.string().trim().min(1).max(50)).max(32).optional(),
    city:z.string().trim().max(100).nullable().optional(),
    address:z.string().trim().max(300).nullable().optional(),
    lat:z.number().min(-90).max(90).nullable().optional(),
    lng:z.number().min(-180).max(180).nullable().optional(),
    budget:z.number().int().positive().max(1000000).nullable().optional()
  }).strict().refine(body=>(body.lat===undefined)===(body.lng===undefined),{
    message:"Latitude and longitude must be supplied together",path:["lat"]
  }).refine(body=>body.lat===undefined||body.lat===null&&body.lng===null||body.lat!==null&&body.lng!==null,{
    message:"Set both coordinates or clear both",path:["lat"]
  });
  const publicProfile=(userId:string)=>{
    const row=db.prepare(`SELECT u.id AS user_id,u.name,u.email,p.diet,p.allergens,p.city,p.address,p.lat,p.lng,
      p.budget,p.budget_configured,p.updated_at
      FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.id=?`).get(userId) as any;
    return row?{...row,allergens:JSON.parse(row.allergens||"[]"),budget:row.budget==null?null:Number(row.budget),
      budget_configured:Boolean(row.budget_configured)}:null;
  };
  const inTransaction=(work:()=>void)=>{
    db.exec("BEGIN IMMEDIATE");
    try{work();db.exec("COMMIT");}catch(error){db.exec("ROLLBACK");throw error;}
  };

  app.get("/api/health",(_req,res)=>res.json({ok:true}));
  app.post("/api/auth/signup",async(req,res,next)=>{try{
    const body=signupSchema.parse(req.body);
    const result=await signup(body);
    res.cookie(SESSION_COOKIE_NAME,result.token,cookieOptions).status(201).json({user:result.user});
  }catch(e:any){next(e);}});
  app.post("/api/auth/login",async(req,res,next)=>{try{
    const body=z.object({email:z.string().trim().email().max(254),password:z.string().min(1).max(128)}).parse(req.body);
    const result=await login(body.email,body.password);
    res.cookie(SESSION_COOKIE_NAME,result.token,cookieOptions).json({user:result.user});
  }catch(e:any){next(e);}});
  app.post("/api/eval/token",(req,res,next)=>{try{
    const schema=z.object({diet:z.enum(["veg","jain","eggetarian","nonveg"]),allergens:z.array(z.string().trim().min(1).max(50)).max(32).default([]),city:z.string().max(100).default(""),budget:z.number().int().positive().max(1000000).optional()});
    res.json(evalToken(schema.parse(req.body)));
  }catch(e:any){next(e);}});

  app.get("/api/auth/session",auth,(req,res)=>{
    const profile=publicProfile((req as any).userId);
    if(!profile)return res.status(404).json({error:"User profile not found"});
    res.json({user:{id:profile.user_id,email:profile.email,name:profile.name},profile});
  });
  app.post("/api/auth/logout",auth,(req,res)=>{
    revokeSession((req as any).sessionId,(req as any).userId);
    res.clearCookie(SESSION_COOKIE_NAME,{...cookieOptions,maxAge:undefined}).json({ok:true});
  });
  app.get("/api/profile",auth,(req,res)=>{
    const profile=publicProfile((req as any).userId);
    if(!profile)return res.status(404).json({error:"User profile not found"});
    res.json(profile);
  });
  app.get("/api/location/availability",auth,(req,res)=>{
    res.json(commerce.deliveryAvailabilityForUser((req as any).userId));
  });
  app.put("/api/profile",auth,(req,res,next)=>{
    try{
      const id=(req as any).userId;
      const body=profileSchema.parse(req.body);
      if(body.email!==undefined&&db.prepare("SELECT id FROM users WHERE LOWER(email)=? AND id<>?").get(body.email.toLowerCase(),id)){
        return res.status(409).json({error:"Email already registered"});
      }
      const fields=["diet","allergens","city","address","lat","lng","budget"].filter(key=>body[key as keyof typeof body]!==undefined);
      inTransaction(()=>{
        if(body.name!==undefined||body.email!==undefined){
          const userFields:string[]=[],values:SQLInputValue[]=[];
          if(body.name!==undefined){userFields.push("name=?");values.push(body.name);}
          if(body.email!==undefined){userFields.push("email=?");values.push(body.email.toLowerCase());}
          userFields.push("updated_at=CURRENT_TIMESTAMP");
          db.prepare(`UPDATE users SET ${userFields.join(",")} WHERE id=?`).run(...values,id);
        }
        if(fields.length){
          const profileValues:SQLInputValue[]=fields.map(key=>{
            if(key==="allergens")return JSON.stringify((body.allergens||[]).map(value=>value.toLowerCase()));
            if(key==="diet")return body.diet||null;
            if(key==="city")return body.city??null;
            if(key==="address")return body.address??null;
            if(key==="lat")return body.lat??null;
            if(key==="lng")return body.lng??null;
            return body.budget??null;
          });
          db.prepare(`UPDATE profiles SET ${fields.map(key=>`${key}=?`).join(",")},updated_at=CURRENT_TIMESTAMP WHERE user_id=?`)
            .run(...profileValues,id);
        }
        if(body.budget!==undefined)db.prepare("UPDATE profiles SET budget_configured=? WHERE user_id=?").run(body.budget===null?0:1,id);
      });
      res.json(publicProfile(id));
    }catch(e:any){
      if(String(e).includes("UNIQUE constraint failed: users.email"))return res.status(409).json({error:"Email already registered"});
      next(e);
    }
  });

  app.get("/api/restaurants",(req,res)=>res.json(commerce.searchRestaurants(req.query)));
  app.get("/api/restaurants/:id",(req,res,next)=>{try{res.json(commerce.getMenu(String(req.params.id)));}catch(e:any){next(e);}});
  app.get("/api/restaurants/:id/menu",(req,res,next)=>{try{res.json(commerce.getMenu(String(req.params.id)));}catch(e:any){next(e);}});
  app.get("/api/dishes",(req,res)=>{
    let sql="SELECT d.*,r.name AS restaurant_name,r.city,r.is_open FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE 1=1";
    const p:any[]=[], q=req.query as any;
    const scalar=(v:any)=>Array.isArray(v)?String(v[0]):String(v);
    if(q.city){sql+=" AND LOWER(r.city)=LOWER(?)";p.push(scalar(q.city));}
    if(q.vegetarian==="true"){sql+=" AND d.veg_type='veg'";}
    if(q.nonvegetarian==="true"){sql+=" AND d.veg_type='nonveg'";}
    if(q.jain==="true"){sql+=" AND d.jain_friendly=1";}
    if(q.min_price){sql+=" AND d.price>=?";p.push(Number(scalar(q.min_price)));}
    if(q.max_price){sql+=" AND d.price<=?";p.push(Number(scalar(q.max_price)));}
    if(q.min_rating){sql+=" AND d.rating>=?";p.push(Number(scalar(q.min_rating)));}
    if(q.spice_level){sql+=" AND d.spice_level=?";p.push(Number(scalar(q.spice_level)));}
    const rows=db.prepare(sql).all(...p) as any[];
    res.json(rows.map(d=>({...d,jain_friendly:Boolean(d.jain_friendly),allergens:JSON.parse(d.allergens||"[]"),is_open:Boolean(d.is_open)})));
  });
  app.get("/api/dishes/:id",(req,res)=>{
    const d=db.prepare("SELECT d.*,r.name AS restaurant_name,r.city,r.is_open FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=?").get(String(req.params.id)) as any;
    if(!d)return res.status(404).json({error:"Dish not found"});
    res.json({...d,jain_friendly:Boolean(d.jain_friendly),allergens:JSON.parse(d.allergens||"[]"),is_open:Boolean(d.is_open)});
  });

  const optionalConversationId=(value:unknown)=>{
    const raw=Array.isArray(value)?value[0]:value;
    if(typeof raw!=="string"||!raw.trim())return undefined;
    const parsed=z.string().uuid().safeParse(raw);
    return parsed.success?parsed.data:undefined;
  };
  app.get("/api/cart",auth,(req,res)=>{
    const userId=(req as any).userId;
    const context=getConversationContext(userId,optionalConversationId(req.query.conversation_id));
    res.json({...commerce.viewCart(userId),budget:budgetSummaryFor(userId,context)});
  });
  app.post("/api/cart/items",auth,(req,res,next)=>{try{
    const body=z.object({dish_id:z.string(),quantity:z.number().int().positive().default(1),conversation_id:z.string().uuid().optional(),request_id:z.string().uuid().optional()}).parse(req.body);
    const userId=(req as any).userId,context=getConversationContext(userId,body.conversation_id);
    res.status(201).json({...commerce.addToCart(userId,body.dish_id,body.quantity,activeBudgetFor(userId,undefined,context),body.request_id),budget:budgetSummaryFor(userId,context)});
  }catch(e:any){next(e);}});
  app.put("/api/cart/items/:id",auth,(req,res,next)=>{try{
    const body=z.object({quantity:z.number().int().positive(),conversation_id:z.string().uuid().optional()}).parse(req.body);
    const userId=(req as any).userId,context=getConversationContext(userId,body.conversation_id);
    res.json({...commerce.updateCartItem(userId,String(req.params.id),body.quantity,activeBudgetFor(userId,undefined,context)),budget:budgetSummaryFor(userId,context)});
  }catch(e:any){next(e);}});
  app.delete("/api/cart/items/:id",auth,(req,res,next)=>{try{
    const userId=(req as any).userId;
    const context=getConversationContext(userId,optionalConversationId(req.query.conversation_id??req.body?.conversation_id));
    res.json({...commerce.removeCartItem(userId,String(req.params.id)),budget:budgetSummaryFor(userId,context)});
  }catch(e:any){next(e);}});
  app.delete("/api/cart",auth,(req,res)=>{
    const userId=(req as any).userId;
    const context=getConversationContext(userId,optionalConversationId(req.query.conversation_id??req.body?.conversation_id));
    res.json({...commerce.clearCart(userId),budget:budgetSummaryFor(userId,context)});
  });

  app.post("/api/orders/preview",auth,(req,res,next)=>{try{
    const body=z.object({conversation_id:z.string().uuid().optional()}).parse(req.body||{});
    const userId=(req as any).userId,context=getConversationContext(userId,body.conversation_id);
    res.json(commerce.previewOrder(userId,activeBudgetFor(userId,undefined,context)));
  }catch(e:any){next(e);}});
  app.post("/api/orders",auth,(req,res,next)=>{try{
    const body=z.object({confirmation_id:z.string().min(1)}).parse(req.body);
    res.status(201).json(commerce.placeOrder((req as any).userId,body.confirmation_id));
  }catch(e:any){next(e);}});
  app.get("/api/orders",auth,(req,res)=>res.json(commerce.listOrders((req as any).userId)));
  app.get("/api/orders/:id",auth,(req,res,next)=>{try{res.json(commerce.getOrder((req as any).userId,String(req.params.id)));}catch(e:any){next(e);}});
  app.post("/api/orders/:id/cancel",auth,(req,res,next)=>{try{res.json(commerce.cancelOrder((req as any).userId,String(req.params.id)));}catch(e:any){next(e);}});
  app.post("/api/agent/message",auth,async(req,res,next)=>{try{
    const body=z.object({message:z.string().default(""),conversation_id:z.string().uuid().optional(),request_id:z.string().uuid().optional()}).parse(req.body);
    res.json(await processMessage((req as any).userId,body.message,body.conversation_id,body.request_id));
  }catch(e:any){next(e);}});
  app.post("/api/agent/reset",auth,(req,res,next)=>{try{
    const body=z.object({conversation_id:z.string().uuid().optional()}).parse(req.body||{});
    const userId=(req as any).userId;
    const context=clearAgentConversation(userId,body.conversation_id);
    res.json({ok:true,conversation_id:context.conversationId,budget:budgetSummaryFor(userId,context)});
  }catch(e:any){next(e);}});
  app.post("/api/agent/add-option",auth,(req,res,next)=>{try{
    const body=z.object({dish_id:z.string(),conversation_id:z.string().uuid().optional(),request_id:z.string().uuid().optional()}).parse(req.body);
    res.json(addRecommendedDish((req as any).userId,body.dish_id,body.conversation_id,body.request_id));
  }catch(e:any){next(e);}});
  app.post("/api/agent/restaurant-menu",auth,(req,res,next)=>{try{
    const body=z.object({restaurant_id:z.string(),conversation_id:z.string().uuid().optional()}).parse(req.body);
    res.json(showRestaurantMenu((req as any).userId,body.restaurant_id,body.conversation_id));
  }catch(e:any){next(e);}});
  app.post("/api/agent/confirm",auth,async(req,res,next)=>{try{
    const body=z.object({conversation_id:z.string().uuid().optional()}).parse(req.body||{});
    res.json(await processMessage((req as any).userId,"yes confirm",body.conversation_id));
  }catch(e:any){next(e);}});
  app.get("/api/orders/:id/events",auth,(req,res)=>{
    res.setHeader("Content-Type","text/event-stream");
    res.setHeader("Cache-Control","no-cache");
    res.setHeader("Connection","keep-alive");
    const userId=(req as any).userId, orderId=String(req.params.id);
    const send=()=>{try{res.write(`data: ${JSON.stringify(commerce.getOrder(userId,orderId))}\n\n`);}catch{res.end();}};
    send();
    const timer=setInterval(send,3000);
    req.on("close",()=>clearInterval(timer));
  });

  mountMcp(app);

  app.use((err:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    if(err instanceof z.ZodError)return res.status(400).json({error:"Invalid input",details:err.issues});
    res.status(err.status||500).json({error:err.message||"Internal server error"});
  });
  return app;
}
