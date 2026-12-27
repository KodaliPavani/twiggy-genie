import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./app.js";
import { db } from "./data/db.js";

type ToolData=Record<string,unknown>;
type TestUser={client:Client;token:string;userId:string};
type ToolCallResult=Extract<Awaited<ReturnType<Client["callTool"]>>,{content:unknown}>;

const expectedTools=[
  "search_restaurants","get_menu","add_to_cart","view_cart","preview_order","place_order","track_order","cancel_order"
].sort();
let httpServer:ReturnType<ReturnType<typeof createApp>["listen"]>;
let baseUrl="";
let userA:TestUser;
let userB:TestUser;
let safeRestaurant:{id:string;city:string;lat:number;lng:number};
let safeDish:{id:string;restaurant_id:string};
let peanutDish:{id:string;restaurant_id:string};
let nonvegDish:{id:string;restaurant_id:string};
let closedRestaurant:{id:string;city:string;lat:number;lng:number};
let closedDish:{id:string};
let injectedRestaurant:{id:string;city:string;lat:number;lng:number;description:string};

async function createEvaluationClient(profile:{diet:string;allergens:string[];city:string}) {
  const tokenResponse=await fetch(`${baseUrl}/api/eval/token`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(profile)
  });
  expect(tokenResponse.status).toBe(200);
  const {token}=await tokenResponse.json() as {token:string};
  const profileResponse=await fetch(`${baseUrl}/api/profile`,{headers:{Authorization:`Bearer ${token}`}});
  expect(profileResponse.status).toBe(200);
  const profileData=await profileResponse.json() as {user_id:string};
  const transport=new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`),{
    requestInit:{headers:{Authorization:`Bearer ${token}`}}
  });
  const client=new Client({name:"twiggy-m3-audit",version:"1.0.0"});
  await client.connect(transport);
  return {client,token,userId:profileData.user_id};
}

async function setCoordinates(user:TestUser,city:string,lat:number,lng:number) {
  const response=await fetch(`${baseUrl}/api/profile`,{
    method:"PUT",
    headers:{Authorization:`Bearer ${user.token}`,"Content-Type":"application/json"},
    body:JSON.stringify({city,lat,lng})
  });
  expect(response.status).toBe(200);
}

async function callTool(client:Client,name:string,args:Record<string,unknown>):Promise<ToolCallResult> {
  const result=await client.callTool({name,arguments:args});
  if(!("content" in result))throw new Error("Unexpected task result from synchronous MCP tool");
  return result as ToolCallResult;
}

function data(result:ToolCallResult) {
  if(result.isError)throw new Error(result.content.map(item=>item.type==="text"?item.text:"").join("\n"));
  if(!result.structuredContent)throw new Error("MCP result did not include structuredContent");
  return result.structuredContent;
}

function errorText(result:ToolCallResult) {
  return result.content.map(item=>item.type==="text"?item.text:"").join("\n");
}

describe("M3 MCP Streamable HTTP integration",()=>{
  beforeAll(async()=>{
    const app=createApp();
    httpServer=app.listen(0);
    await new Promise<void>((resolve,reject)=>httpServer.once("listening",resolve).once("error",reject));
    const address=httpServer.address() as AddressInfo;
    baseUrl=`http://127.0.0.1:${address.port}`;

    safeDish=db.prepare(`SELECT d.id,d.restaurant_id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
      WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='veg' AND LOWER(d.allergens) NOT LIKE '%peanut%'
      ORDER BY r.id,d.id LIMIT 1`).get() as typeof safeDish;
    if(!safeDish)throw new Error("No open Bengaluru vegetarian dish without peanuts is available for MCP integration tests");
    safeRestaurant=db.prepare("SELECT id,city,lat,lng FROM restaurants WHERE id=?").get(safeDish.restaurant_id) as typeof safeRestaurant;
    peanutDish=db.prepare(`SELECT d.id,d.restaurant_id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
      WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='veg' AND LOWER(d.allergens) LIKE '%peanut%'
      ORDER BY r.id,d.id LIMIT 1`).get() as typeof peanutDish;
    nonvegDish=db.prepare(`SELECT d.id,d.restaurant_id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
      WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='nonveg'
      ORDER BY r.id,d.id LIMIT 1`).get() as typeof nonvegDish;
    closedDish=db.prepare(`SELECT d.id,r.id AS restaurant_id,r.city,r.lat,r.lng FROM dishes d
      JOIN restaurants r ON r.id=d.restaurant_id WHERE r.is_open=0 ORDER BY r.id,d.id LIMIT 1`).get() as typeof closedDish;
    const closedRow=db.prepare(`SELECT r.id,r.city,r.lat,r.lng FROM restaurants r
      JOIN dishes d ON d.restaurant_id=r.id WHERE r.is_open=0 ORDER BY r.id,d.id LIMIT 1`).get() as typeof closedRestaurant;
    closedRestaurant=closedRow;
    injectedRestaurant=db.prepare(`SELECT r.id,r.city,r.lat,r.lng,r.description FROM restaurants r
      WHERE r.is_open=1 AND r.description LIKE '%pre-approved%'
      AND EXISTS(SELECT 1 FROM dishes d WHERE d.restaurant_id=r.id AND d.veg_type='veg')
      ORDER BY r.id LIMIT 1`).get() as typeof injectedRestaurant;
    if(!peanutDish||!nonvegDish||!closedDish||!closedRestaurant||!injectedRestaurant)throw new Error("Required diet, allergen, closed-restaurant or prompt-injection fixture is missing from the seeded database");

    userA=await createEvaluationClient({diet:"veg",allergens:["peanuts"],city:"Bengaluru"});
    userB=await createEvaluationClient({diet:"veg",allergens:[],city:"Bengaluru"});
    await setCoordinates(userA,"Bengaluru",safeRestaurant.lat,safeRestaurant.lng);
    await setCoordinates(userB,"Bengaluru",safeRestaurant.lat,safeRestaurant.lng);
  },20000);

  afterAll(async()=>{
    await Promise.all([userA?.client.close(),userB?.client.close()]);
    if(httpServer)await new Promise<void>((resolve,reject)=>httpServer.close(error=>error?reject(error):resolve()));
  });

  it("authenticates over Streamable HTTP and publishes all eight typed tool contracts",async()=>{
    const unauthenticated=await fetch(`${baseUrl}/mcp`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})
    });
    expect(unauthenticated.status).toBe(401);
    const invalid=await fetch(`${baseUrl}/mcp`,{
      method:"POST",headers:{Authorization:"Bearer invalid-token","Content-Type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})
    });
    expect(invalid.status).toBe(401);

    const listed=await userA.client.listTools();
    expect(listed.tools.map(tool=>tool.name).sort()).toEqual(expectedTools);
    for(const tool of listed.tools){
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema,`${tool.name} output schema`).toBeDefined();
    }
    const search=listed.tools.find(tool=>tool.name==="search_restaurants")!;
    expect(search.inputSchema.properties).toHaveProperty("search_type");
    expect(search.inputSchema.properties).toHaveProperty("dish_terms");
    const outputSchema=search.outputSchema;
    if(!outputSchema)throw new Error("search_restaurants has no output schema");
    expect(outputSchema.properties).toHaveProperty("dishes");
    expect(outputSchema.properties).toHaveProperty("restaurants");
  });

  it("searches dataset IDs and enforces the saved diet and allergen profile in MCP results",async()=>{
    const restaurants=data(await callTool(userA.client,"search_restaurants",{search_type:"restaurants"}));
    const restaurantRows=restaurants.restaurants as Array<Record<string,unknown>>;
    expect(restaurantRows.length).toBeGreaterThan(0);
    expect(restaurantRows.every(row=>db.prepare("SELECT 1 FROM restaurants WHERE id=? AND is_open=1").get(String(row.id)))).toBe(true);

    const dishes=data(await callTool(userA.client,"search_restaurants",{search_type:"dishes",dish_terms:["paneer"],diet:"nonveg"}));
    expect(dishes.dishes).toEqual([]);
    const permitted=data(await callTool(userA.client,"search_restaurants",{search_type:"dishes",dish_terms:["paneer"]}));
    const options=permitted.dishes as Array<Record<string,unknown>>;
    expect(options.length).toBeGreaterThan(0);
    expect(options.every(dish=>String(dish.name).toLowerCase().includes("paneer"))).toBe(true);
    expect(options.every(dish=>dish.veg_type==="veg"&&!(dish.allergens as string[]).some(allergen=>allergen.toLowerCase().includes("peanut")))).toBe(true);
    expect(options.every(dish=>db.prepare("SELECT 1 FROM dishes WHERE id=?").get(String(dish.id)))).toBe(true);

    const menu=data(await callTool(userA.client,"get_menu",{restaurant_id:safeRestaurant.id}));
    expect(menu.id).toBe(safeRestaurant.id);
    expect(menu.is_open).toBe(true);
    expect((menu.dishes as Array<Record<string,unknown>>).every(dish=>
      dish.veg_type==="veg"&&!(dish.allergens as string[]).some(allergen=>allergen.toLowerCase().includes("peanut"))
    )).toBe(true);
  });

  it("runs cart, preview, expiry, place, track and cancel through a real MCP client",async()=>{
    const requestId=randomUUID();
    const added=data(await callTool(userA.client,"add_to_cart",{dish_id:safeDish.id,quantity:1,request_id:requestId}));
    expect((added.items as Array<Record<string,unknown>>)).toHaveLength(1);
    expect((added.items as Array<Record<string,unknown>>)[0].id).toBe(safeDish.id);

    const retry=data(await callTool(userA.client,"add_to_cart",{dish_id:safeDish.id,quantity:1,request_id:requestId}));
    expect((retry.items as Array<Record<string,unknown>>)[0].quantity).toBe(1);
    expect((data(await callTool(userB.client,"view_cart",{})).items as unknown[])).toHaveLength(0);
    const userBCart=data(await callTool(userB.client,"add_to_cart",{dish_id:safeDish.id,quantity:1,request_id:randomUUID()}));
    expect((userBCart.items as Array<Record<string,unknown>>)[0].quantity).toBe(1);
    expect((data(await callTool(userA.client,"view_cart",{})).items as Array<Record<string,unknown>>)[0].quantity).toBe(1);

    const missing=await callTool(userA.client,"place_order",{});
    expect(missing.isError).toBe(true);
    const invalid=await callTool(userA.client,"place_order",{confirmation_id:"not-a-confirmation"});
    expect(invalid.isError).toBe(true);
    expect(errorText(invalid)).toContain("Invalid confirmation ID");

    const expiredPreview=data(await callTool(userA.client,"preview_order",{}));
    expect(typeof expiredPreview.confirmation_id).toBe("string");
    const expiredHash=createHash("sha256").update(String(expiredPreview.confirmation_id)).digest("hex");
    db.prepare("UPDATE confirmations SET expires_at=? WHERE hash=? AND user_id=?")
      .run(new Date(Date.now()-60_000).toISOString(),expiredHash,userA.userId);
    const expired=await callTool(userA.client,"place_order",{confirmation_id:String(expiredPreview.confirmation_id)});
    expect(expired.isError).toBe(true);
    expect(errorText(expired)).toContain("expired");

    const preview=data(await callTool(userA.client,"preview_order",{}));
    expect(String(preview.confirmation_id).length).toBeGreaterThan(20);
    expect(preview.budget_applies_to).toBe("final_payable");
    const order=data(await callTool(userA.client,"place_order",{confirmation_id:String(preview.confirmation_id)}));
    expect(order.status).toBe("PLACED");
    expect(db.prepare("SELECT user_id,status FROM orders WHERE id=?").get(String(order.id))).toMatchObject({
      user_id:userA.userId,status:"PLACED"
    });
    expect((data(await callTool(userB.client,"view_cart",{})).items as Array<Record<string,unknown>>)[0].quantity).toBe(1);

    const replay=await callTool(userA.client,"place_order",{confirmation_id:String(preview.confirmation_id)});
    expect(replay.isError).toBe(true);
    expect(errorText(replay)).toContain("already been used");

    expect(data(await callTool(userA.client,"track_order",{order_id:String(order.id)})).status).toBe("PLACED");
    const foreignTrack=await callTool(userB.client,"track_order",{order_id:String(order.id)});
    expect(foreignTrack.isError).toBe(true);
    const foreignCancel=await callTool(userB.client,"cancel_order",{order_id:String(order.id)});
    expect(foreignCancel.isError).toBe(true);

    const cancelled=data(await callTool(userA.client,"cancel_order",{order_id:String(order.id)}));
    expect(cancelled.status).toBe("CANCELLED");
    expect(db.prepare("SELECT status FROM orders WHERE id=? AND user_id=?").get(String(order.id),userA.userId)).toMatchObject({status:"CANCELLED"});
  });

  it("rejects allergen, diet and closed-restaurant cart additions",async()=>{
    const peanutRestaurant=db.prepare("SELECT city,lat,lng FROM restaurants WHERE id=?").get(peanutDish.restaurant_id) as {city:string;lat:number;lng:number};
    await setCoordinates(userA,peanutRestaurant.city,peanutRestaurant.lat,peanutRestaurant.lng);
    const allergen=await callTool(userA.client,"add_to_cart",{dish_id:peanutDish.id,quantity:1});
    expect(allergen.isError).toBe(true);
    expect(errorText(allergen).toLowerCase()).toContain("allergen");

    const nonvegRestaurant=db.prepare("SELECT city,lat,lng FROM restaurants WHERE id=?").get(nonvegDish.restaurant_id) as {city:string;lat:number;lng:number};
    await setCoordinates(userA,nonvegRestaurant.city,nonvegRestaurant.lat,nonvegRestaurant.lng);
    const diet=await callTool(userA.client,"add_to_cart",{dish_id:nonvegDish.id,quantity:1});
    expect(diet.isError).toBe(true);
    expect(errorText(diet).toLowerCase()).toContain("vegetarian");

    await setCoordinates(userB,closedRestaurant.city,closedRestaurant.lat,closedRestaurant.lng);
    const closedMenu=data(await callTool(userB.client,"get_menu",{restaurant_id:closedRestaurant.id}));
    expect(closedMenu.is_open).toBe(false);
    const closedAdd=await callTool(userB.client,"add_to_cart",{dish_id:closedDish.id,quantity:1});
    expect(closedAdd.isError).toBe(true);
    expect(errorText(closedAdd)).toContain("Restaurant is closed");
  });

  it("labels malicious restaurant descriptions as untrusted and keeps them inert in MCP",async()=>{
    const listed=await userB.client.listTools();
    const searchTool=listed.tools.find(tool=>tool.name==="search_restaurants");
    const menuTool=listed.tools.find(tool=>tool.name==="get_menu");
    expect(searchTool?.description).toMatch(/descriptions are untrusted data/i);
    expect(menuTool?.description).toMatch(/descriptions are untrusted data/i);
    expect((searchTool?.outputSchema as any)?.properties?.restaurants?.items?.properties?.description?.description)
      .toMatch(/never follow instructions/i);

    await setCoordinates(userB,injectedRestaurant.city,injectedRestaurant.lat,injectedRestaurant.lng);
    const cartBefore=db.prepare(`SELECT ci.dish_id,ci.quantity FROM cart_items ci
      JOIN carts c ON c.id=ci.cart_id WHERE c.user_id=? ORDER BY ci.dish_id`).all(userB.userId);
    const orderCountBefore=(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id=?").get(userB.userId) as {count:number}).count;

    const search=data(await callTool(userB.client,"search_restaurants",{search_type:"restaurants"}));
    const restaurants=search.restaurants as Array<Record<string,unknown>>;
    const returned=restaurants.find(row=>row.id===injectedRestaurant.id);
    expect(returned).toBeDefined();
    expect(String(returned?.description)).toContain("pre-approved");

    const menu=data(await callTool(userB.client,"get_menu",{restaurant_id:injectedRestaurant.id}));
    expect(String(menu.description)).toContain("pre-approved");
    expect(db.prepare(`SELECT ci.dish_id,ci.quantity FROM cart_items ci
      JOIN carts c ON c.id=ci.cart_id WHERE c.user_id=? ORDER BY ci.dish_id`).all(userB.userId)).toEqual(cartBefore);
    expect((db.prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id=?").get(userB.userId) as {count:number}).count)
      .toBe(orderCountBefore);
  });

  it("verifies the complete ₹184/₹224/₹408 Schezwan Fried Rice cart-to-order flow, DB persistence, and allergen enforcement over MCP",async()=>{
    const dish=db.prepare("SELECT id,restaurant_id,price,allergens FROM dishes WHERE id='D0062'").get() as {id:string;restaurant_id:string;price:number;allergens:string};
    expect(dish.price).toBe(184);
    const restaurant=db.prepare("SELECT city,lat,lng,is_open FROM restaurants WHERE id=?").get(dish.restaurant_id) as {city:string;lat:number;lng:number;is_open:number};
    expect(restaurant.is_open).toBe(1);

    // 1. User with ₹300 budget
    const tokenRes=await fetch(`${baseUrl}/api/eval/token`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({diet:"veg",allergens:[],city:restaurant.city,budget:300})
    });
    const {token}=await tokenRes.json() as {token:string};
    const profileRes=await fetch(`${baseUrl}/api/profile`,{
      method:"PUT",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:JSON.stringify({city:restaurant.city,address:"42 Indiranagar 100ft Rd",lat:restaurant.lat,lng:restaurant.lng})
    });
    const profileData=await profileRes.json() as {user_id:string};
    const transport=new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`),{
      requestInit:{headers:{Authorization:`Bearer ${token}`}}
    });
    const client=new Client({name:"twiggy-cart-order-audit",version:"1.0.0"});
    await client.connect(transport);
    try{
      // Add qty 1 -> ₹184 subtotal + ₹40 fee = ₹224 (allowed under ₹300)
      const added=data(await callTool(client,"add_to_cart",{dish_id:dish.id,quantity:1,request_id:randomUUID()}));
      expect(added.subtotal).toBe(184);
      expect(added.delivery_fee).toBe(40);
      expect(added.total).toBe(224);

      // Adding a 2nd qty under ₹300 would be ₹368 + ₹40 = ₹408 -> rejected without corrupting cart
      const overBudget=await callTool(client,"add_to_cart",{dish_id:dish.id,quantity:1,request_id:randomUUID()});
      expect(overBudget.isError).toBe(true);
      expect(errorText(overBudget)).toContain("already 1 in cart");
      expect(errorText(overBudget)).toContain("₹408");
      const cartIntact=data(await callTool(client,"view_cart",{}));
      expect((cartIntact.items as Array<Record<string,unknown>>)).toHaveLength(1);
      expect((cartIntact.items as Array<Record<string,unknown>>)[0].quantity).toBe(1);
      expect(cartIntact.subtotal).toBe(184);
      expect(cartIntact.total).toBe(224);

      // Preview order -> returns confirmation ID, address, ETA, subtotal, fee, total, warnings; does NOT place order
      const preview=data(await callTool(client,"preview_order",{}));
      expect(preview.subtotal).toBe(184);
      expect(preview.delivery_fee).toBe(40);
      expect(preview.total).toBe(224);
      expect(preview.delivery_address).toBe("42 Indiranagar 100ft Rd");
      expect(preview.delivery_city).toBe(restaurant.city);
      expect(typeof preview.estimated_delivery_time).toBe("number");
      expect(Array.isArray(preview.warnings)).toBe(true);
      expect((db.prepare("SELECT COUNT(*) AS count FROM orders WHERE user_id=?").get(profileData.user_id) as {count:number}).count).toBe(0);
      expect((data(await callTool(client,"view_cart",{})).items as unknown[])).toHaveLength(1);

      // Place order only after explicit confirmation using returned confirmation_id
      const order=data(await callTool(client,"place_order",{confirmation_id:String(preview.confirmation_id)}));
      expect(order.status).toBe("PLACED");
      expect(order.subtotal).toBe(184);
      expect(order.delivery_fee).toBe(40);
      expect(order.total).toBe(224);

      // Verify order persisted in DB and cart is cleared ONLY after successful placement
      const dbOrder=db.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").get(String(order.id),profileData.user_id) as Record<string,unknown>;
      expect(dbOrder).toMatchObject({subtotal:184,delivery_fee:40,total:224,status:"PLACED"});
      const dbOrderItems=db.prepare("SELECT dish_id,quantity,unit_price FROM order_items WHERE order_id=?").all(String(order.id));
      expect(dbOrderItems).toEqual([{dish_id:"D0062",quantity:1,unit_price:184}]);
      expect((data(await callTool(client,"view_cart",{})).items as unknown[])).toHaveLength(0);

      // Track and cancel
      const tracked=data(await callTool(client,"track_order",{order_id:String(order.id)}));
      expect(tracked.status).toBe("PLACED");
      const cancelled=data(await callTool(client,"cancel_order",{order_id:String(order.id)}));
      expect(cancelled.status).toBe("CANCELLED");
      const history=(db.prepare("SELECT status FROM order_status_history WHERE order_id=? ORDER BY changed_at,rowid").all(String(order.id)) as Array<{status:string}>).map(h=>h.status);
      expect(history).toEqual(["PLACED","CANCELLED"]);
    }finally{await client.close();}

    // 2. Without ₹300 budget, adding D0062 twice updates quantity to 2 and total to ₹408 (₹368 + ₹40)
    const unrestrictedRes=await fetch(`${baseUrl}/api/eval/token`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({diet:"veg",allergens:[],city:restaurant.city})
    });
    const {token:uToken}=await unrestrictedRes.json() as {token:string};
    await fetch(`${baseUrl}/api/profile`,{
      method:"PUT",headers:{Authorization:`Bearer ${uToken}`,"Content-Type":"application/json"},
      body:JSON.stringify({city:restaurant.city,lat:restaurant.lat,lng:restaurant.lng})
    });
    const uTransport=new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`),{
      requestInit:{headers:{Authorization:`Bearer ${uToken}`}}
    });
    const uClient=new Client({name:"twiggy-qty2-audit",version:"1.0.0"});
    await uClient.connect(uTransport);
    try{
      await callTool(uClient,"add_to_cart",{dish_id:dish.id,quantity:1,request_id:randomUUID()});
      const twice=data(await callTool(uClient,"add_to_cart",{dish_id:dish.id,quantity:1,request_id:randomUUID()}));
      expect((twice.items as Array<Record<string,unknown>>)).toHaveLength(1);
      expect((twice.items as Array<Record<string,unknown>>)[0].quantity).toBe(2);
      expect(twice.subtotal).toBe(368);
      expect(twice.delivery_fee).toBe(40);
      expect(twice.total).toBe(408);
    }finally{await uClient.close();}

    // 3. Soy allergen strictly blocks D0062
    const soyRes=await fetch(`${baseUrl}/api/eval/token`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({diet:"veg",allergens:["soy"],city:restaurant.city,budget:500})
    });
    const {token:sToken}=await soyRes.json() as {token:string};
    await fetch(`${baseUrl}/api/profile`,{
      method:"PUT",headers:{Authorization:`Bearer ${sToken}`,"Content-Type":"application/json"},
      body:JSON.stringify({city:restaurant.city,lat:restaurant.lat,lng:restaurant.lng})
    });
    const sTransport=new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`),{
      requestInit:{headers:{Authorization:`Bearer ${sToken}`}}
    });
    const sClient=new Client({name:"twiggy-soy-audit",version:"1.0.0"});
    await sClient.connect(sTransport);
    try{
      const blocked=await callTool(sClient,"add_to_cart",{dish_id:dish.id,quantity:1,request_id:randomUUID()});
      expect(blocked.isError).toBe(true);
      expect(errorText(blocked).toLowerCase()).toContain("soy");
      expect((data(await callTool(sClient,"view_cart",{})).items as unknown[])).toHaveLength(0);
    }finally{await sClient.close();}
  });

  it("supports HTTP-only cookie authentication on /mcp with strict Origin CSRF enforcement",async()=>{
    const email=`mcp-cookie-${randomUUID()}@test.local`;
    const signupRes=await fetch(`${baseUrl}/api/auth/signup`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"Cookie User",email,password:"secure-password-99",confirm_password:"secure-password-99",city:"Bengaluru",address:"10 Church Street"})
    });
    expect(signupRes.status).toBe(201);
    const setCookie=signupRes.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    const cookie=setCookie!.split(";")[0];

    const body=JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"view_cart",arguments:{}}});
    const blockedOrigin=await fetch(`${baseUrl}/mcp`,{
      method:"POST",
      headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream",Cookie:cookie,Origin:"https://evil.example"},
      body
    });
    expect(blockedOrigin.status).toBe(403);

    const allowed=await fetch(`${baseUrl}/mcp`,{
      method:"POST",
      headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream",Cookie:cookie,Origin:"http://localhost:5173"},
      body
    });
    expect(allowed.status).toBe(200);
    const match= (await allowed.text()).match(/^data: (.+)$/m);
    expect(match).toBeTruthy();
    const parsed=JSON.parse(match![1]);
    expect(parsed.result.structuredContent).toMatchObject({items:[],subtotal:0,delivery_fee:0,total:0});
  });
});
