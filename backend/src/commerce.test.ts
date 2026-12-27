import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { db } from "./data/db.js";
import { advanceOrder, DELIVERY_FEE, haversine, searchDishes } from "./services/commerce.js";

type Row=Record<string,any>;
const app=createApp();
const datasetDir=[
  path.resolve(process.cwd(),"../dataset"),
  path.resolve(process.cwd(),"dataset"),
  path.resolve(process.cwd(),"../../dataset")
].find(directory=>fs.existsSync(path.join(directory,"restaurants.json")));
if(!datasetDir)throw new Error("Dataset files were not found from the backend test working directory");
const sourceRestaurants=JSON.parse(fs.readFileSync(path.join(datasetDir,"restaurants.json"),"utf8")) as Row[];
const sourceDishes=JSON.parse(fs.readFileSync(path.join(datasetDir,"dishes.json"),"utf8")) as Row[];

async function evaluationToken(options:{diet?:string;allergens?:string[];city?:string;budget?:number}={}) {
  const response=await request(app).post("/api/eval/token").send({
    diet:options.diet||"nonveg",allergens:options.allergens||[],city:options.city||"Bengaluru",budget:options.budget
  });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

function headers(token:string) {
  return {Authorization:`Bearer ${token}`};
}

function openDishForRestaurant(restaurantId:string) {
  return db.prepare("SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.id=? AND r.is_open=1 ORDER BY d.id LIMIT 1")
    .get(restaurantId) as Row|undefined;
}

describe("M2 Commerce API audit",()=>{
  it("verifies the live database is a field-exact seed of all dataset restaurants and dishes",()=>{
    const restaurantRows=db.prepare("SELECT * FROM restaurants ORDER BY id").all() as Row[];
    const dishRows=db.prepare("SELECT * FROM dishes ORDER BY id").all() as Row[];
    expect(restaurantRows).toHaveLength(120);
    expect(dishRows).toHaveLength(3000);
    expect(db.prepare("SELECT COUNT(DISTINCT id) AS count FROM restaurants").get()).toMatchObject({count:120});
    expect(db.prepare("SELECT COUNT(DISTINCT id) AS count FROM dishes").get()).toMatchObject({count:3000});
    expect(restaurantRows.map(row=>row.id)).toEqual(Array.from({length:120},(_,index)=>`R${String(index+1).padStart(3,"0")}`));
    expect(dishRows.map(row=>row.id)).toEqual(Array.from({length:3000},(_,index)=>`D${String(index+1).padStart(4,"0")}`));
    expect((db.prepare("SELECT COUNT(*) AS count FROM dishes d LEFT JOIN restaurants r ON r.id=d.restaurant_id WHERE r.id IS NULL").get() as Row).count).toBe(0);

    const verifyFields=(source:Row[],actualRows:Row[],table:string,booleanFields:string[],jsonFields:string[])=>{
      const byId=new Map(actualRows.map(row=>[row.id,row]));
      for(const row of source){
        const actual=byId.get(row.id);
        expect(actual).toBeTruthy();
        for(const [field,expected] of Object.entries(row)){
          let value=actual![field];
          if(booleanFields.includes(field))value=Boolean(value);
          if(jsonFields.includes(field))value=JSON.parse(value);
          expect(value,`${table}.${row.id}.${field}`).toEqual(expected);
        }
      }
    };
    verifyFields(sourceRestaurants,restaurantRows,"restaurants",["is_open"],[]);
    verifyFields(sourceDishes,dishRows,"dishes",["jain_friendly"],["allergens"]);
  });

  it("searches restaurants by city, cuisine and minimum rating using only open database rows",async()=>{
    const city="Bengaluru";
    const cityRows=db.prepare("SELECT * FROM restaurants WHERE LOWER(city)=LOWER(?) AND is_open=1 ORDER BY rating DESC").all(city) as Row[];
    const allByCity=await request(app).get(`/api/restaurants?city=${encodeURIComponent(city)}`);
    expect(allByCity.status).toBe(200);
    expect(allByCity.body.map((row:Row)=>row.id)).toEqual(cityRows.map(row=>row.id));
    expect(allByCity.body.every((row:Row)=>row.city===city&&row.is_open)).toBe(true);

    const cuisine=String(cityRows[0].cuisine);
    const threshold=4.2;
    const expected=db.prepare("SELECT * FROM restaurants WHERE LOWER(city)=LOWER(?) AND LOWER(cuisine)=LOWER(?) AND rating>=? AND is_open=1 ORDER BY rating DESC")
      .all(city,cuisine,threshold) as Row[];
    const filtered=await request(app).get(`/api/restaurants?city=${encodeURIComponent(city)}&cuisine=${encodeURIComponent(cuisine)}&min_rating=${threshold}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.map((row:Row)=>row.id)).toEqual(expected.map(row=>row.id));
    expect(filtered.body.every((row:Row)=>row.is_open&&row.rating>=threshold&&row.cuisine===cuisine)).toBe(true);
  });

  it.each([
    ["vegetarian", "vegetarian=true", "SELECT id FROM dishes WHERE veg_type='veg' ORDER BY id"],
    ["non-vegetarian", "nonvegetarian=true", "SELECT id FROM dishes WHERE veg_type='nonveg' ORDER BY id"],
    ["Jain-friendly", "jain=true", "SELECT id FROM dishes WHERE jain_friendly=1 ORDER BY id"],
    ["price below ₹300", "max_price=299", "SELECT id FROM dishes WHERE price<=299 ORDER BY id"],
    ["spice level 5", "spice_level=5", "SELECT id FROM dishes WHERE spice_level=5 ORDER BY id"]
  ])("returns actual database records for %s dish filters",async(_label,query,sql)=>{
    const response=await request(app).get(`/api/dishes?${query}`);
    const expected=(db.prepare(sql).all() as Row[]).map(row=>row.id);
    expect(response.status).toBe(200);
    expect(response.body.map((row:Row)=>row.id).sort()).toEqual(expected);
  });

  it("keeps paneer, chapathi and roti natural-language searches specific",async()=>{
    const token=await evaluationToken({city:"Bengaluru"});
    const paneer=await request(app).post("/api/agent/message").set(headers(token)).send({message:"Show me paneer dishes"});
    expect(paneer.status).toBe(200);
    expect(paneer.body.options.length).toBeGreaterThan(0);
    expect(paneer.body.options.every((dish:Row)=>dish.name.toLowerCase().includes("paneer"))).toBe(true);
    expect(paneer.body.options.some((dish:Row)=>/pav bhaji|pani puri|gulab jamun/i.test(dish.name))).toBe(false);

    for(const term of ["chapathi","roti"]){
      const result=await request(app).post("/api/agent/message").set(headers(token)).send({message:`Show me ${term}`});
      expect(result.status).toBe(200);
      expect(result.body.options.every((dish:Row)=>dish.name.toLowerCase().includes(term))).toBe(true);
      expect(result.body.options).toHaveLength(0);
    }
  });

  it("enforces natural-language diet, active budget, spice and allergen filters",async()=>{
    const spicyToken=await evaluationToken({diet:"veg",city:"Bengaluru"});
    const spicy=await request(app).post("/api/agent/message").set(headers(spicyToken))
      .send({message:"Show me spicy vegetarian dishes under ₹300"});
    expect(spicy.status).toBe(200);
    expect(spicy.body.options.length).toBeGreaterThan(0);
    expect(spicy.body.options.every((dish:Row)=>dish.veg_type==="veg"&&dish.spice_level>=4&&dish.price+DELIVERY_FEE<=300)).toBe(true);

    const safe=await request(app).post("/api/agent/message").set(headers(spicyToken))
      .send({message:"Show me dishes without peanuts"});
    expect(safe.status).toBe(200);
    expect(safe.body.options.length).toBeGreaterThan(0);
    expect(safe.body.options.every((dish:Row)=>dish.allergens.every((allergen:string)=>!allergen.toLowerCase().includes("peanut")))).toBe(true);
  });

  it("calculates ETA from preparation plus travel at two address coordinates and preserves it in order records",async()=>{
    const city="Bengaluru",token=await evaluationToken({city}),auth=headers(token);
    const locations=db.prepare("SELECT * FROM restaurants WHERE city=? AND is_open=1 ORDER BY id").all(city) as Row[];
    let first:Row|undefined,second:Row|undefined;
    for(const a of locations){
      const b=locations.find(candidate=>{
        const distance=haversine(Number(a.lat),Number(a.lng),Number(candidate.lat),Number(candidate.lng));
        return distance>=2&&distance<=14;
      });
      if(b){first=a;second=b;break;}
    }
    expect(first&&second).toBeTruthy();
    const firstDish=openDishForRestaurant(first!.id)!;
    const firstAddress=await request(app).put("/api/profile").set(auth).send({lat:first!.lat,lng:first!.lng});
    expect(firstAddress.status).toBe(200);
    const speed=Number(process.env.TRAVEL_SPEED_KMH||30);
    const firstResults=searchDishes(firstAddress.body.user_id,{restaurantIds:[first!.id]});
    const firstMatch=firstResults.find((dish:Row)=>dish.id===firstDish.id);
    if(!firstMatch)throw new Error("Restaurant dish was absent from the first-coordinate search");
    expect(firstMatch.eta_is_approximate).toBe(false);
    expect(firstMatch.eta_minutes).toBe(Math.ceil(firstMatch.prep_minutes+firstMatch.distance_km/speed*60));

    const secondAddress=await request(app).put("/api/profile").set(auth).send({lat:second!.lat,lng:second!.lng});
    expect(secondAddress.status).toBe(200);
    const secondResults=searchDishes(secondAddress.body.user_id,{restaurantIds:[first!.id]});
    const secondMatch=secondResults.find((dish:Row)=>dish.id===firstDish.id);
    if(!secondMatch)throw new Error("Restaurant dish was absent from the second-coordinate search");
    expect(secondMatch.eta_minutes).toBe(Math.ceil(secondMatch.prep_minutes+secondMatch.distance_km/speed*60));
    expect(secondMatch.eta_minutes).toBeGreaterThan(firstMatch.eta_minutes);

    const added=await request(app).post("/api/cart/items").set(auth).send({dish_id:firstDish.id,quantity:1});
    expect(added.status).toBe(201);
    const preview=await request(app).post("/api/orders/preview").set(auth).send({});
    expect(preview.body.estimated_delivery_time).toBe(secondMatch.eta_minutes);
    const placed=await request(app).post("/api/orders").set(auth).send({confirmation_id:preview.body.confirmation_id});
    expect(placed.status).toBe(201);
    expect(placed.body.estimated_delivery).toBe(String(secondMatch.eta_minutes));
  });

  it("rejects unsupported locations and excludes restaurants beyond the configured radius",async()=>{
    const unsupportedToken=await evaluationToken({city:"Vijayawada"});
    const unsupported=await request(app).get("/api/location/availability").set(headers(unsupportedToken));
    expect(unsupported.body.status).toBe("unsupported_city");
    const refusal=await request(app).post("/api/agent/message").set(headers(unsupportedToken)).send({message:"Show me food"});
    expect(refusal.body.reply).toContain("hasn't reached Vijayawada yet");
    expect(refusal.body.options).toHaveLength(0);

    const token=await evaluationToken({city:"Bengaluru"}),auth=headers(token);
    const profile=await request(app).put("/api/profile").set(auth).send({lat:0,lng:0});
    expect(profile.status).toBe(200);
    expect(searchDishes(profile.body.user_id)).toHaveLength(0);
    expect((await request(app).get("/api/location/availability").set(auth)).body.status).toBe("no_restaurants_nearby");
  });

  it("allows closed-menu inspection but rejects closed venues from searches and all order paths",async()=>{
    const closed=db.prepare("SELECT * FROM restaurants WHERE is_open=0 ORDER BY id LIMIT 1").get() as Row;
    const closedDish=db.prepare("SELECT * FROM dishes WHERE restaurant_id=? ORDER BY id LIMIT 1").get(closed.id) as Row;
    const token=await evaluationToken({city:closed.city}),auth=headers(token);
    await request(app).put("/api/profile").set(auth).send({lat:closed.lat,lng:closed.lng});

    const searchable=await request(app).get(`/api/restaurants?city=${encodeURIComponent(closed.city)}`);
    expect(searchable.body.some((restaurant:Row)=>restaurant.id===closed.id)).toBe(false);
    const menu=await request(app).get(`/api/restaurants/${closed.id}/menu`);
    expect(menu.status).toBe(200);
    expect(menu.body.is_open).toBe(false);
    expect(menu.body.dishes.length).toBeGreaterThan(0);
    const rejected=await request(app).post("/api/cart/items").set(auth).send({dish_id:closedDish.id,quantity:1});
    expect(rejected.status).toBe(409);
    expect(rejected.body.error).toContain("Restaurant is closed");

    await request(app).get("/api/cart").set(auth);
    const userId=(await request(app).get("/api/profile").set(auth)).body.user_id as string;
    const cartId=(db.prepare("SELECT id FROM carts WHERE user_id=?").get(userId) as Row|undefined)?.id;
    expect(cartId).toBeTruthy();
    db.prepare("INSERT INTO cart_items(id,cart_id,dish_id,quantity) VALUES(?,?,?,1)").run(randomUUID(),cartId,closedDish.id);
    const preview=await request(app).post("/api/orders/preview").set(auth).send({});
    expect(preview.status).toBe(409);
    expect(preview.body.error).toContain("restaurant in the cart is closed");
    await request(app).delete("/api/cart").set(auth);

    const open=db.prepare("SELECT * FROM restaurants WHERE city=? AND is_open=1 ORDER BY id LIMIT 1").get(closed.city) as Row;
    const openDish=openDishForRestaurant(open.id)!;
    await request(app).put("/api/profile").set(auth).send({lat:open.lat,lng:open.lng});
    const added=await request(app).post("/api/cart/items").set(auth).send({dish_id:openDish.id,quantity:1});
    expect(added.status).toBe(201);
    const openPreview=await request(app).post("/api/orders/preview").set(auth).send({});
    expect(openPreview.status).toBe(200);
    try{
      db.prepare("UPDATE restaurants SET is_open=0 WHERE id=?").run(open.id);
      const placed=await request(app).post("/api/orders").set(auth).send({confirmation_id:openPreview.body.confirmation_id});
      expect(placed.status).toBe(409);
      expect(String(placed.body.error).toLowerCase()).toContain("restaurant is closed");
    }finally{
      db.prepare("UPDATE restaurants SET is_open=1 WHERE id=?").run(open.id);
      await request(app).delete("/api/cart").set(auth);
    }
  });

  it("keeps cart subtotal, fee and payable total correct through duplicate adds and quantity changes",async()=>{
    const restaurant=db.prepare("SELECT * FROM restaurants WHERE city='Bengaluru' AND is_open=1 ORDER BY id LIMIT 1").get() as Row;
    const dish=openDishForRestaurant(restaurant.id)!;
    const token=await evaluationToken({diet:"nonveg",city:"Bengaluru"}),auth=headers(token);
    await request(app).put("/api/profile").set(auth).send({lat:restaurant.lat,lng:restaurant.lng});

    const first=await request(app).post("/api/cart/items").set(auth).send({dish_id:dish.id,quantity:1});
    expect(first.status).toBe(201);
    const duplicate=await request(app).post("/api/cart/items").set(auth).send({dish_id:dish.id,quantity:1});
    expect(duplicate.status).toBe(201);
    expect(duplicate.body.items).toHaveLength(1);
    expect(duplicate.body.items[0].quantity).toBe(2);
    expect(duplicate.body.subtotal).toBe(Number(dish.price)*2);
    expect(duplicate.body.delivery_fee).toBe(DELIVERY_FEE);
    expect(duplicate.body.total).toBe(duplicate.body.subtotal+duplicate.body.delivery_fee);

    const updated=await request(app).put(`/api/cart/items/${duplicate.body.items[0].cart_item_id}`).set(auth).send({quantity:3});
    expect(updated.status).toBe(200);
    expect(updated.body.items[0].quantity).toBe(3);
    expect(updated.body.subtotal).toBe(Number(dish.price)*3);
    expect(updated.body.total).toBe(updated.body.subtotal+DELIVERY_FEE);
    const removed=await request(app).delete(`/api/cart/items/${duplicate.body.items[0].cart_item_id}`).set(auth);
    expect(removed.body.items).toHaveLength(0);
    expect(removed.body.subtotal).toBe(0);
    expect(removed.body.delivery_fee).toBe(0);
    expect(removed.body.total).toBe(0);
  });

  it("rejects over-budget additions without changing persisted cart records",async()=>{
    const restaurant=db.prepare("SELECT * FROM restaurants WHERE city='Bengaluru' AND is_open=1 ORDER BY id LIMIT 1").get() as Row;
    const dish=openDishForRestaurant(restaurant.id)!;
    const token=await evaluationToken({diet:"nonveg",city:"Bengaluru",budget:1}),auth=headers(token);
    await request(app).put("/api/profile").set(auth).send({lat:restaurant.lat,lng:restaurant.lng});
    const before=(await request(app).get("/api/cart").set(auth)).body;
    const result=await request(app).post("/api/cart/items").set(auth).send({dish_id:dish.id,quantity:1});
    const after=(await request(app).get("/api/cart").set(auth)).body;
    expect(result.status).toBe(400);
    expect(after.items).toEqual(before.items);
    expect(after.subtotal).toBe(before.subtotal);
  });

  it("records the full order lifecycle and rejects invalid status transitions",async()=>{
    const restaurant=db.prepare("SELECT * FROM restaurants WHERE city='Bengaluru' AND is_open=1 ORDER BY id LIMIT 1").get() as Row;
    const dish=openDishForRestaurant(restaurant.id)!;
    const token=await evaluationToken({diet:"nonveg",city:"Bengaluru"}),auth=headers(token);
    const profile=await request(app).get("/api/profile").set(auth);
    await request(app).put("/api/profile").set(auth).send({lat:restaurant.lat,lng:restaurant.lng});
    await request(app).post("/api/cart/items").set(auth).send({dish_id:dish.id,quantity:1});
    const preview=await request(app).post("/api/orders/preview").set(auth).send({});
    const placed=await request(app).post("/api/orders").set(auth).send({confirmation_id:preview.body.confirmation_id});
    expect(placed.status).toBe(201);
    expect(placed.body.status).toBe("PLACED");
    const userId=profile.body.user_id;
    const id=placed.body.id as string;

    db.prepare("UPDATE orders SET status='UNKNOWN' WHERE id=? AND user_id=?").run(id,userId);
    expect(()=>advanceOrder(userId,id)).toThrow(/Invalid order status transition/);
    db.prepare("UPDATE orders SET status='PLACED' WHERE id=? AND user_id=?").run(id,userId);

    const states=["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED"];
    for(const status of states.slice(1)){
      const current=advanceOrder(userId,id);
      expect(current.status).toBe(status);
    }
    const persisted=db.prepare("SELECT status FROM orders WHERE id=?").get(id) as Row;
    const history=(db.prepare("SELECT status FROM order_status_history WHERE order_id=? ORDER BY changed_at,rowid").all(id) as Row[]).map(row=>row.status);
    expect(persisted.status).toBe("DELIVERED");
    expect(history).toEqual(states);
    const invalidCancel=await request(app).post(`/api/orders/${id}/cancel`).set(auth).send({});
    expect(invalidCancel.status).toBe(409);
    expect((await request(app).post("/api/orders").set(auth).send({})).status).toBe(400);
  });
});
