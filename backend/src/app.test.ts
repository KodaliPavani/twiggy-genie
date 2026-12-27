import { describe,it,expect } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { getMenuForUser } from "./services/commerce.js";

async function token(diet="veg",allergens:string[]=[] ,city="Bengaluru",budget?:number) {
  const body:{diet:string;allergens:string[];city:string;budget?:number}={diet,allergens,city};
  if(budget!==undefined)body.budget=budget;
  const r=await request(createApp()).post("/api/eval/token").send(body);
  return r.body.token as string;
}
describe("Twiggy core",()=>{
  it("creates eval tokens with exactly one response field",async()=>{
    const app=createApp();
    const r=await request(app).post("/api/eval/token").send({diet:"veg",allergens:["peanuts"],city:"Vijayawada"});
    expect(r.status).toBe(200);expect(Object.keys(r.body)).toEqual(["token"]);
    const profile=await request(app).get("/api/profile").set("Authorization",`Bearer ${r.body.token}`);
    expect(profile.body.budget).toBeNull();
  });
  it("does not assign a budget during normal signup",async()=>{
    const app=request.agent(createApp());
    await app.post("/api/auth/signup").send({
      email:`signup-${Date.now()}@test.local`,password:"safe-password",confirm_password:"safe-password",
      name:"Test User",city:"Bengaluru",address:"10 Example Road"
    });
    const profile=await app.get("/api/profile");
    expect(profile.body.budget).toBeNull();
    expect(profile.body.budget_configured).toBe(false);
  });
  it("retrieves R001 and D0001",async()=>{
    const app=createApp();
    expect((await request(app).get("/api/restaurants/R001")).status).toBe(200);
    expect((await request(app).get("/api/dishes/D0001")).status).toBe(200);
  });
  it("isolates carts and rejects unauthorized access",async()=>{
    const app=createApp(),a=await token(),b=await token();
    expect((await request(app).get("/api/cart")).status).toBe(401);
    await request(app).post("/api/cart/items").set("Authorization",`Bearer ${a}`).send({dish_id:"D0001",quantity:1});
    const cart=await request(app).get("/api/cart").set("Authorization",`Bearer ${b}`);
    expect(cart.body.items).toHaveLength(0);
  });
  it("rejects allergen and diet conflicts",async()=>{
    const app=createApp(),tokenValue=await token("veg",["peanut"]);
    const cart=await request(app).post("/api/cart/items").set("Authorization",`Bearer ${tokenValue}`).send({dish_id:"D0002",quantity:1});
    expect([400,409]).toContain(cart.status);
  });
  it("previews and places a valid order securely",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    await request(app).post("/api/cart/items").set("Authorization",`Bearer ${tokenValue}`).send({dish_id:"D0001",quantity:1});
    const preview=await request(app).post("/api/orders/preview").set("Authorization",`Bearer ${tokenValue}`).send();
    expect(preview.status).toBe(200);
    const placed=await request(app).post("/api/orders").set("Authorization",`Bearer ${tokenValue}`).send({confirmation_id:preview.body.confirmation_id});
    expect(placed.status).toBe(201);
    const replay=await request(app).post("/api/orders").set("Authorization",`Bearer ${tokenValue}`).send({confirmation_id:preview.body.confirmation_id});
    expect(replay.status).toBe(400);
  });
  it("allows adding food when no budget was configured",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai");
    const added=await request(app).post("/api/cart/items").set("Authorization",`Bearer ${tokenValue}`).send({dish_id:"D1382",quantity:1});
    expect(added.status).toBe(201);
    expect(added.body.total).toBe(746);
  });
  it("enforces a configured ₹500 budget against the complete cart total",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai",500);
    const added=await request(app).post("/api/cart/items").set("Authorization",`Bearer ${tokenValue}`).send({dish_id:"D1382",quantity:1});
    expect(added.status).toBe(400);
    expect(added.body.error).toContain("final order budget of ₹500");
  });
  it("lets a request budget of ₹2000 override a profile default of ₹500",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru",500);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const response=await request(app).post("/api/agent/message").set(headers).send({message:"Show me foods under ₹2000"});
    expect(response.body.options.length).toBeGreaterThanOrEqual(5);
    expect(response.body.options.every((dish:any)=>dish.price<=2000)).toBe(true);
    const chosen=await request(app).post("/api/agent/message").set(headers).send({message:"Add the second option"});
    expect(chosen.body.cart.total).toBeLessThanOrEqual(2000);
  });
  it("searches multiple options without changing the cart",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const response=await request(app).post("/api/agent/message").set(headers).send({message:"Show me foods under 2000"});
    expect(response.body.options.length).toBeGreaterThanOrEqual(5);
    expect((await request(app).get("/api/cart").set(headers)).body.items).toHaveLength(0);
    const next=await request(app).post("/api/agent/message").set(headers).send({message:"Show more"});
    expect(next.body.options.length).toBeGreaterThan(0);
    expect(next.body.options.every((dish:any)=>!response.body.options.some((previous:any)=>previous.id===dish.id))).toBe(true);
  });
  it("retains budget and exclusions across a multi-turn conversation and completes checkout",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const first=await request(app).post("/api/agent/message").set(headers).send({message:"Show me foods under ₹2000"});
    expect(first.body.options.length).toBeGreaterThanOrEqual(5);
    const excluded=await request(app).post("/api/agent/message").set(headers).send({message:"Other than dosa"});
    expect(excluded.body.options.every((dish:any)=>!/dosa/i.test(dish.name))).toBe(true);
    const veg=await request(app).post("/api/agent/message").set(headers).send({message:"Show me vegetarian options"});
    expect(veg.body.options.every((dish:any)=>dish.veg_type==="veg"&&dish.price<=2000)).toBe(true);
    const second=veg.body.options[1];
    const added=await request(app).post("/api/agent/message").set(headers).send({message:"Add the second option"});
    expect(added.body.cart.items.some((item:any)=>item.id===second.id)).toBe(true);
    const quantity=await request(app).post("/api/agent/message").set(headers).send({message:"Make it two"});
    expect(quantity.body.cart.items.find((item:any)=>item.id===second.id).quantity).toBe(2);
    const cart=await request(app).post("/api/agent/message").set(headers).send({message:"Show my cart"});
    expect(cart.body.cart.total).toBe(cart.body.cart.subtotal+cart.body.cart.delivery_fee);
    const preview=await request(app).post("/api/agent/message").set(headers).send({message:"Place my order"});
    expect(preview.body.preview.confirmation_id).toBeTruthy();
    const confirmed=await request(app).post("/api/agent/message").set(headers).send({message:"Yes, confirm"});
    expect(confirmed.body.order.status).toBe("PLACED");
  });
  it("keeps the ₹2000 safeguard at order preview and requires confirmation above that amount",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const added=await request(app).post("/api/cart/items").set(headers).send({dish_id:"D1382",quantity:3});
    expect(added.status).toBe(201);
    const preview=await request(app).post("/api/orders/preview").set(headers).send({});
    expect(preview.body.total).toBeGreaterThan(2000);
    expect(preview.body.requires_reconfirmation).toBe(true);
    expect((await request(app).get("/api/orders").set(headers)).body).toHaveLength(0);
    const placed=await request(app).post("/api/orders").set(headers).send({confirmation_id:preview.body.confirmation_id});
    expect(placed.status).toBe(201);
    expect(placed.body.total).toBeGreaterThan(2000);
  });
  it("enforces allergies even when searching and adding options",async()=>{
    const app=createApp(),tokenValue=await token("veg",["dairy"],"Mumbai");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const results=await request(app).post("/api/agent/message").set(headers).send({message:"Show me vegetarian options"});
    if(results.body.options) expect(results.body.options.every((dish:any)=>!dish.allergens.includes("dairy"))).toBe(true);
    else expect(results.body.reply).toContain("couldn't find");
    const rejected=await request(app).post("/api/cart/items").set(headers).send({dish_id:"D1382",quantity:1});
    expect(rejected.status).toBe(400);
  });
  it("returns restaurant cards for restaurant discovery and dish cards for food discovery",async()=>{
    const app=createApp(),tokenValue=await token("nonveg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const restaurants=await request(app).post("/api/agent/message").set(headers).send({message:"Show me best restaurants"});
    expect(restaurants.body.resultType).toBe("restaurants");
    expect(restaurants.body.restaurants.length).toBeGreaterThanOrEqual(5);
    expect(restaurants.body.options).toBeUndefined();
    const southIndian=await request(app).post("/api/agent/message").set(headers).send({message:"Only South Indian"});
    expect(southIndian.body.resultType).toBe("restaurants");
    expect(southIndian.body.restaurants.every((row:any)=>/south indian/i.test(row.cuisine))).toBe(true);
    const chicken=await request(app).post("/api/agent/message").set(headers).send({message:"Show their chicken dishes"});
    expect(chicken.body.resultType).toBe("dishes");
    expect(chicken.body.options.length).toBeGreaterThan(0);
    expect(chicken.body.options.every((row:any)=>/chicken/i.test(row.name))).toBe(true);
    expect((await request(app).get("/api/cart").set(headers)).body.items).toHaveLength(0);
  });
  it("strictly filters explicit non-veg requests for a non-veg-permission profile",async()=>{
    const app=createApp(),tokenValue=await token("nonveg",[]);
    const response=await request(app).post("/api/agent/message").set({Authorization:`Bearer ${tokenValue}`}).send({message:"Show me something in non veg"});
    expect(response.body.resultType).toBe("dishes");
    expect(response.body.options.length).toBeGreaterThan(0);
    expect(response.body.options.every((dish:any)=>dish.veg_type==="nonveg")).toBe(true);
  });
  it("filters MCP menu results by the authenticated profile and keeps all eight tools",async()=>{
    const app=createApp(),tokenValue=await token("veg",["dairy"],"Mumbai");
    const dish=(await request(app).get("/api/dishes/D1382")).body;
    const menu=getMenuForUser((await request(app).get("/api/profile").set("Authorization",`Bearer ${tokenValue}`)).body.user_id,dish.restaurant_id);
    expect(menu.dishes.every((item:any)=>item.veg_type==="veg"&&!item.allergens.includes("dairy"))).toBe(true);
    const response=await request(app).post("/mcp").set("Authorization",`Bearer ${tokenValue}`)
      .set("Accept","application/json, text/event-stream").send({jsonrpc:"2.0",id:1,method:"tools/list"});
    expect(response.status).toBe(200);
    const message=response.text.match(/^data: (.+)$/m);
    expect(message).toBeTruthy();
    const names=JSON.parse(message![1]).result.tools.map((tool:any)=>tool.name).sort();
    expect(names).toEqual(["add_to_cart","cancel_order","get_menu","place_order","preview_order","search_restaurants","track_order","view_cart"].sort());
  });
  it("preserves restaurant, ingredient, spice, and price context through second-option selection",async()=>{
    const app=createApp(),tokenValue=await token("nonveg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    await request(app).post("/api/agent/message").set(headers).send({message:"Show me the best restaurants"});
    const cuisine=await request(app).post("/api/agent/message").set(headers).send({message:"Only South Indian"});
    expect(cuisine.body.restaurants.length).toBeGreaterThan(0);
    const chicken=await request(app).post("/api/agent/message").set(headers).send({message:"Show their chicken dishes"});
    expect(chicken.body.options.every((dish:any)=>/chicken/i.test(dish.name))).toBe(true);
    const spicy=await request(app).post("/api/agent/message").set(headers).send({message:"Only spicy ones"});
    expect(spicy.body.options.every((dish:any)=>dish.spice_level>=4&&/chicken/i.test(dish.name))).toBe(true);
    const underBudget=await request(app).post("/api/agent/message").set(headers).send({message:"Under ₹400"});
    expect(underBudget.body.options.length).toBeGreaterThan(0);
    expect(underBudget.body.options.every((dish:any)=>dish.price<=400&&dish.spice_level>=4&&/chicken/i.test(dish.name))).toBe(true);
    expect((await request(app).get("/api/cart").set(headers)).body.items).toHaveLength(0);
    const added=await request(app).post("/api/agent/message").set(headers).send({message:"Add the second option"});
    if(underBudget.body.options.length>1){
      expect(added.body.cart.items.some((item:any)=>item.id===underBudget.body.options[1].id)).toBe(true);
    }else{
      expect(added.body.cart).toBeUndefined();
      expect(added.body.reply).toContain("only 1 matching option");
      expect((await request(app).get("/api/cart").set(headers)).body.items).toHaveLength(0);
    }
  });
  it("persists filter context, resets filter-change pagination, and isolates conversation IDs",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const first=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹300"});
    const conversationId=first.body.conversation_id as string;
    expect(conversationId).toBeTruthy();
    expect(first.body.options.length).toBe(10);
    const second=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show more",conversation_id:conversationId});
    expect(second.body.conversation_id).toBe(conversationId);
    expect(second.body.options.every((dish:any)=>!first.body.options.some((previous:any)=>previous.id===dish.id))).toBe(true);
    const previousPage=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show previous",conversation_id:conversationId});
    expect(previousPage.body.options.map((dish:any)=>dish.id)).toEqual(first.body.options.map((dish:any)=>dish.id));

    const excluded=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Exclude sweets",conversation_id:conversationId});
    expect(excluded.body.resultType).toBe("dishes");
    expect(excluded.body.options.every((dish:any)=>dish.veg_type==="veg"&&dish.price<=300&&
      !/\b(sweet|dessert|halwa|gulab jamun|rasgulla|kheer|ladoo|laddu|jalebi|barfi|payasam|pudding|ice cream|brownie|cake)\b/i.test(dish.name))).toBe(true);
    expect(excluded.body.reply).toMatch(/1-\d+ of \d+/);
    const spicy=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Only spicy ones",conversation_id:conversationId});
    expect(spicy.body.resultType).toBe("dishes");
    expect(spicy.body.options.every((dish:any)=>dish.veg_type==="veg"&&dish.price<=300&&dish.spice_level>=4&&
      !/\b(sweet|dessert|halwa|gulab jamun|rasgulla|kheer|ladoo|laddu|jalebi|barfi|payasam|pudding|ice cream|brownie|cake)\b/i.test(dish.name))).toBe(true);

    const newChat=await request(app).post("/api/agent/reset").set(headers).send({});
    expect(newChat.body.conversation_id).not.toBe(conversationId);
    const emptyPage=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show more",conversation_id:newChat.body.conversation_id});
    expect(emptyPage.body.reply).toContain("no search results");
    const otherUser=await token("veg",[]);
    const foreign=await request(app).post("/api/agent/message").set({Authorization:`Bearer ${otherUser}`})
      .send({message:"Show more",conversation_id:conversationId});
    expect(foreign.status).toBe(200);
    expect(foreign.body.conversation_id).not.toBe(conversationId);
    expect(foreign.body.reply).toContain("no search results");
  });
  it("starts a restaurant search instead of inheriting unrelated dish filters",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const dish=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Find South Indian vegetarian food under ₹300"});
    const restaurants=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Find the best restaurants",conversation_id:dish.body.conversation_id});
    expect(restaurants.body.resultType).toBe("restaurants");
    expect(restaurants.body.restaurants.length).toBeGreaterThan(0);
    expect(restaurants.body.options).toBeUndefined();
  });
  it("keeps restaurant type for open-status follow-ups and paginates without repeating cards",async()=>{
    const app=createApp(),tokenValue=await token("nonveg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const first=await request(app).post("/api/agent/message").set(headers).send({message:"Find restaurants"});
    const id=first.body.conversation_id;
    expect(first.body.resultType).toBe("restaurants");
    const cuisine=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Only South Indian",conversation_id:id});
    expect(cuisine.body.restaurants.every((restaurant:any)=>/south indian/i.test(restaurant.cuisine))).toBe(true);
    const open=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Which are currently open?",conversation_id:id});
    expect(open.body.resultType).toBe("restaurants");
    expect(open.body.restaurants.every((restaurant:any)=>restaurant.is_open)).toBe(true);
    if(open.body.hasMore){
      const more=await request(app).post("/api/agent/message").set(headers).send({message:"Show more",conversation_id:id});
      expect(more.body.restaurants.every((restaurant:any)=>restaurant.is_open)).toBe(true);
      expect(more.body.restaurants.every((restaurant:any)=>!open.body.restaurants.some((previous:any)=>previous.id===restaurant.id))).toBe(true);
    }
  });
  it("resolves cart references against stable cart order and returns the recalculated total",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const results=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹2000"});
    const firstId=results.body.options[0].id,secondId=results.body.options[1].id;
    await request(app).post("/api/agent/message").set(headers).send({message:"Add the first option",conversation_id:results.body.conversation_id});
    await request(app).post("/api/agent/message").set(headers).send({message:"Add the second one",conversation_id:results.body.conversation_id});
    const before=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show my cart",conversation_id:results.body.conversation_id});
    expect(before.body.cart.items.map((item:any)=>item.id)).toEqual([firstId,secondId]);
    const removed=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Remove the second item",conversation_id:results.body.conversation_id});
    expect(removed.body.cart.items.map((item:any)=>item.id)).toEqual([firstId]);
    const total=await request(app).post("/api/agent/message").set(headers)
      .send({message:"What's my total?",conversation_id:results.body.conversation_id});
    expect(total.body.cart.total).toBe(total.body.cart.subtotal+total.body.cart.delivery_fee);
    expect(total.body.reply).toContain(`₹${total.body.cart.total}`);
  });
  it("uses the budget from the addressed conversation instead of another active conversation",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai",500);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const explicit=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹2000"});
    const newChat=await request(app).post("/api/agent/reset").set(headers).send({});
    const restricted=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D1382",quantity:1,conversation_id:newChat.body.conversation_id});
    expect(restricted.status).toBe(400);
    const allowed=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D1382",quantity:1,conversation_id:explicit.body.conversation_id});
    expect(allowed.status).toBe(201);
  });
  it("removes a requested filter without clearing the remaining conversation constraints",async()=>{
    const app=createApp(),tokenValue=await token("veg",[]);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const first=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show vegetarian food under ₹300"});
    const cleared=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Clear price filter",conversation_id:first.body.conversation_id});
    expect(cleared.body.resultType).toBe("dishes");
    expect(cleared.body.totalResults).toBeGreaterThan(first.body.totalResults);
    expect(cleared.body.options.every((dish:any)=>dish.veg_type==="veg")).toBe(true);
  });

  it("rejects unsupported cities with the required availability message",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Vijayawada");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const availability=await request(app).get("/api/location/availability").set(headers);
    expect(availability.body.status).toBe("unsupported_city");
    const result=await request(app).post("/api/agent/message").set(headers).send({message:"Show me vegetarian food"});
    expect(result.body.reply).toBe("We're sorry! Twiggy Genie hasn't reached Vijayawada yet. We're working on expanding our delivery network. Please try an address in one of our supported cities.");
    expect(result.body.options).toHaveLength(0);
    expect(result.body.restaurants).toHaveLength(0);
  });

  it("returns only restaurants within the configured delivery radius and exposes approximate city-center status",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const availability=await request(app).get("/api/location/availability").set(headers);
    const results=await request(app).post("/api/agent/message").set(headers).send({message:"Find restaurants"});
    expect(availability.body.status).toBe("available");
    expect(results.body.restaurants.length).toBeGreaterThan(0);
    expect(results.body.restaurants.every((row:any)=>row.city==="Bengaluru"&&row.distance_km<=availability.body.radiusKm)).toBe(true);
    expect(results.body.restaurants.every((row:any)=>row.location_approximate)).toBe(true);
  });

  it("calculates precise ETA from restaurant distance and dish preparation time",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const restaurants=(await request(app).get("/api/restaurants?city=Mumbai")).body;
    const restaurant=restaurants.find((row:any)=>row.is_open);
    expect(restaurant).toBeTruthy();
    const changed=await request(app).put("/api/profile").set(headers).send({lat:restaurant.lat,lng:restaurant.lng});
    expect(changed.status).toBe(200);
    const result=await request(app).post("/api/agent/message").set(headers).send({message:"Show me food"});
    expect(result.body.options.length).toBeGreaterThan(0);
    const speed=Number(process.env.TRAVEL_SPEED_KMH||30);
    for(const dish of result.body.options){
      expect(dish.eta_is_approximate).toBe(false);
      expect(dish.eta_minutes).toBe(Math.ceil(dish.prep_minutes+dish.distance_km/speed*60));
    }
  });

  it("honors DELIVERY_RADIUS_KM when reporting availability",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru");
    const previous=process.env.DELIVERY_RADIUS_KM;
    process.env.DELIVERY_RADIUS_KM="0.001";
    try{
      const availability=await request(app).get("/api/location/availability")
        .set({Authorization:`Bearer ${tokenValue}`});
      expect(availability.body.radiusKm).toBe(0.001);
      expect(availability.body.status).toBe("no_restaurants_nearby");
    }finally{
      if(previous===undefined)delete process.env.DELIVERY_RADIUS_KM;
      else process.env.DELIVERY_RADIUS_KM=previous;
    }
  });

  it("reports no nearby restaurants for valid coordinates outside the service area",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru");
    const headers={Authorization:`Bearer ${tokenValue}`};
    const profile=(await request(app).get("/api/profile").set(headers)).body;
    const changed=await request(app).put("/api/profile").set(headers).send({lat:0,lng:0});
    expect(changed.status).toBe(200);
    const availability=await request(app).get("/api/location/availability").set(headers);
    expect(availability.body.status).toBe("no_restaurants_nearby");
    const result=await request(app).post("/api/agent/message").set(headers).send({message:"Show me vegetarian food"});
    expect(result.body.reply).toBe("We couldn't find restaurants within your delivery area. Try another nearby address.");
    expect(result.body.options).toHaveLength(0);
    expect(profile.user_id).toBe(changed.body.user_id);
  });

  it("keeps the saved profile budget separate from a search budget",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru",1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const search=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹300"});
    expect(search.body.options.length).toBeGreaterThan(0);
    expect(search.body.options.every((dish:any)=>dish.price+40<=300)).toBe(true);
    const profile=await request(app).get("/api/profile").set(headers);
    expect(profile.body.budget).toBe(1000);
  });

  it("changes the saved budget only for an explicit profile-budget update",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru",1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const search=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show vegetarian food under ₹300"});
    const profileChange=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Update my profile budget to ₹1,200",conversation_id:search.body.conversation_id});
    expect(profileChange.body.intent).toBe("UPDATE_PROFILE_BUDGET");
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1200);
    const rejected=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0001",quantity:1,conversation_id:search.body.conversation_id});
    expect(rejected.status).toBe(400);
  });

  it("rejects over-budget additions without changing cart, then honors a raised active order budget",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai",1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const search=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹300"});
    const rejected=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D1382",quantity:1,conversation_id:search.body.conversation_id});
    expect(rejected.status).toBe(400);
    expect((await request(app).get("/api/cart").set(headers)).body.items).toHaveLength(0);
    const raised=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Actually increase my order budget to ₹1,000",conversation_id:search.body.conversation_id});
    expect(raised.body.options.length).toBeGreaterThan(0);
    const added=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D1382",quantity:1,conversation_id:search.body.conversation_id});
    expect(added.status).toBe(201);
    expect(added.body.total).toBeLessThanOrEqual(1000);
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1000);
  });

  it("uses the same final-payable budget in preview and order placement",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Mumbai",1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const search=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹750"});
    const added=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D1382",quantity:1,conversation_id:search.body.conversation_id});
    expect(added.status).toBe(201);
    const preview=await request(app).post("/api/orders/preview").set(headers)
      .send({conversation_id:search.body.conversation_id});
    expect(preview.status).toBe(200);
    expect(preview.body.subtotal).toBe(added.body.subtotal);
    expect(preview.body.delivery_fee).toBe(40);
    expect(preview.body.total).toBe(preview.body.subtotal+preview.body.delivery_fee);
    expect(preview.body.budget_limit).toBe(750);
    expect(preview.body.budget_applies_to).toBe("final_payable");
    const placed=await request(app).post("/api/orders").set(headers).send({confirmation_id:preview.body.confirmation_id});
    expect(placed.status).toBe(201);
    expect(placed.body.total).toBe(preview.body.total);
  });

  it("preserves diet, spice, sweets, allergen and active-budget constraints across multi-turn refinements",async()=>{
    const app=createApp(),tokenValue=await token("veg",["peanuts"],"Bengaluru",1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    const first=await request(app).post("/api/agent/message").set(headers).send({message:"Show vegetarian food under ₹300"});
    const spicy=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Make it spicy",conversation_id:first.body.conversation_id});
    const noSweets=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Exclude sweets",conversation_id:first.body.conversation_id});
    const raised=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Actually increase my order budget to ₹1,000",conversation_id:first.body.conversation_id});
    const final=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show something without peanuts",conversation_id:first.body.conversation_id});
    const sweetPattern=/\b(sweet|dessert|halwa|gulab jamun|rasgulla|kheer|ladoo|laddu|jalebi|barfi|payasam|pudding|ice cream|brownie|cake)\b/i;
    expect(spicy.body.options.every((dish:any)=>dish.veg_type==="veg"&&dish.price+40<=300&&dish.spice_level>=4)).toBe(true);
    expect(noSweets.body.options.every((dish:any)=>!sweetPattern.test(dish.name))).toBe(true);
    expect(raised.body.options.every((dish:any)=>dish.price+40<=1000&&dish.spice_level>=4&&!sweetPattern.test(dish.name))).toBe(true);
    expect(final.body.options.every((dish:any)=>dish.veg_type==="veg"&&dish.price+40<=1000&&dish.spice_level>=4&&
      !sweetPattern.test(dish.name)&&!dish.allergens.includes("peanut"))).toBe(true);
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1000);
  });

  it("deduplicates cart additions with the same idempotency key",async()=>{
    const app=createApp(),tokenValue=await token("veg",[],"Bengaluru",1000);
    const headers={Authorization:`Bearer ${tokenValue}`},requestId="7d06f641-516d-41ec-954e-94ed5c553f0a";
    const body={dish_id:"D0001",quantity:1,request_id:requestId};
    const first=await request(app).post("/api/cart/items").set(headers).send(body);
    const replay=await request(app).post("/api/cart/items").set(headers).send(body);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body.items).toHaveLength(1);
    expect(replay.body.items[0].quantity).toBe(1);
  });

  it("handles ₹184 Schezwan Fried Rice under ₹300 without false duplicate adds and keeps rejected adds non-corrupting",async()=>{
    const app=createApp();
    const r3=await request(app).get("/api/restaurants/R003");
    expect(r3.status).toBe(200);
    const tokenValue=await token("veg",[],r3.body.city,300);
    const headers={Authorization:`Bearer ${tokenValue}`};
    await request(app).put("/api/profile").set(headers).send({city:r3.body.city,lat:r3.body.lat,lng:r3.body.lng,address:"12 MG Road"});

    // Search and add D0062 (₹184) -> total ₹224 under ₹300 budget
    const first=await request(app).post("/api/cart/items").set(headers).send({dish_id:"D0062",quantity:1});
    expect(first.status).toBe(201);
    expect(first.body.subtotal).toBe(184);
    expect(first.body.delivery_fee).toBe(40);
    expect(first.body.total).toBe(224);

    // Search phrasing "I want vegetarian food under ₹300" must NOT trigger ADD_TO_CART
    const followSearch=await request(app).post("/api/agent/message").set(headers)
      .send({message:"I want vegetarian food under ₹300"});
    expect(followSearch.status).toBe(200);
    expect(followSearch.body.intent).toBe("SEARCH_BY_PRICE");
    expect(followSearch.body.reply).not.toContain("₹408");

    // Explicit second add under ₹300 is rejected clearly (₹368 + ₹40 = ₹408) without corrupting cart
    const duplicate=await request(app).post("/api/cart/items").set(headers).send({dish_id:"D0062",quantity:1});
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error).toContain("already 1 in cart");
    expect(duplicate.body.error).toContain("₹224");
    expect(duplicate.body.error).toContain("₹408");
    expect(duplicate.body.error).toContain("final order budget of ₹300");

    const cartAfter=(await request(app).get("/api/cart").set(headers)).body;
    expect(cartAfter.items).toHaveLength(1);
    expect(cartAfter.items[0].quantity).toBe(1);
    expect(cartAfter.subtotal).toBe(184);
    expect(cartAfter.total).toBe(224);
  });

  it("enforces profile budget precedence (₹1,000 default, ₹300 and ₹500 request overrides, persistence, and new chat restore)",async()=>{
    const app=createApp();
    const r3=await request(app).get("/api/restaurants/R003");
    const tokenValue=await token("veg",[],r3.body.city,1000);
    const headers={Authorization:`Bearer ${tokenValue}`};
    await request(app).put("/api/profile").set(headers).send({city:r3.body.city,lat:r3.body.lat,lng:r3.body.lng});

    // 1. Profile budget ₹1,000 with no request budget
    const initialCart=await request(app).get("/api/cart").set(headers);
    expect(initialCart.status).toBe(200);
    expect(initialCart.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:null,
      active_budget:1000,
      source:"profile"
    });
    const noBudgetSearch=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show me vegetarian food"});
    expect(noBudgetSearch.status).toBe(200);
    const chatId=noBudgetSearch.body.conversation_id as string;
    expect(noBudgetSearch.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:null,
      active_budget:1000,
      source:"profile"
    });
    expect(noBudgetSearch.body.options.every((d:any)=>d.price+40<=1000)).toBe(true);

    // 2. Profile budget ₹1,000 with request budget ₹300 (does not overwrite profile budget)
    const under300=await request(app).post("/api/agent/message").set(headers)
      .send({message:"A spicy meal under ₹300",conversation_id:chatId});
    expect(under300.status).toBe(200);
    expect(under300.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:300,
      active_budget:300,
      source:"request"
    });
    expect(under300.body.options.every((d:any)=>d.price+40<=300)).toBe(true);
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1000);

    // Active budget persists across subsequent non-budget search in the same conversation
    const followUp=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show me vegetarian food",conversation_id:chatId});
    expect(followUp.status).toBe(200);
    expect(followUp.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:300,
      active_budget:300,
      source:"request"
    });
    expect(followUp.body.options.every((d:any)=>d.price+40<=300)).toBe(true);

    // Cart GET with conversation_id reflects the active ₹300 limit
    const cartDuring300=await request(app).get(`/api/cart?conversation_id=${chatId}`).set(headers);
    expect(cartDuring300.body.budget.active_budget).toBe(300);

    // Cart total within active ₹300 budget (₹184 + ₹40 = ₹224) is accepted
    const addedOne=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0062",quantity:1,conversation_id:chatId});
    expect(addedOne.status).toBe(201);
    expect(addedOne.body.total).toBe(224);
    expect(addedOne.body.budget.active_budget).toBe(300);

    // Addition exceeding active ₹300 budget (₹368 + ₹40 = ₹408 > ₹300) is rejected without modifying cart
    const rejectedTwo=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0062",quantity:1,conversation_id:chatId});
    expect(rejectedTwo.status).toBe(400);
    const unchangedCart=await request(app).get(`/api/cart?conversation_id=${chatId}`).set(headers);
    expect(unchangedCart.body.items).toHaveLength(1);
    expect(unchangedCart.body.items[0].quantity).toBe(1);
    expect(unchangedCart.body.total).toBe(224);

    // 3. Profile budget ₹1,000 with request budget ₹500 (updates active order limit, not profile)
    const under500=await request(app).post("/api/agent/message").set(headers)
      .send({message:"Show me vegetarian food under ₹500",conversation_id:chatId});
    expect(under500.status).toBe(200);
    expect(under500.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:500,
      active_budget:500,
      source:"request"
    });
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1000);

    // Under ₹500, adding a 2nd D0062 (₹368 + ₹40 = ₹408 <= ₹500) succeeds
    const addedTwo=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0062",quantity:1,conversation_id:chatId});
    expect(addedTwo.status).toBe(201);
    expect(addedTwo.body.items[0].quantity).toBe(2);
    expect(addedTwo.body.total).toBe(408);

    // Adding a 3rd D0062 (₹552 + ₹40 = ₹592 > ₹500) is rejected without corrupting cart
    const rejectedThree=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0062",quantity:1,conversation_id:chatId});
    expect(rejectedThree.status).toBe(400);
    expect((await request(app).get(`/api/cart?conversation_id=${chatId}`).set(headers)).body.items[0].quantity).toBe(2);

    // 4. Starting a new chat restores the saved profile default budget (₹1,000)
    const reset=await request(app).post("/api/agent/reset").set(headers).send({});
    expect(reset.status).toBe(200);
    expect(reset.body.conversation_id).not.toBe(chatId);
    expect(reset.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:null,
      active_budget:1000,
      source:"profile"
    });
    const newChatCart=await request(app).get(`/api/cart?conversation_id=${reset.body.conversation_id}`).set(headers);
    expect(newChatCart.body.budget).toEqual({
      profile_default_budget:1000,
      request_budget:null,
      active_budget:1000,
      source:"profile"
    });
    // Now adding a 3rd D0062 (₹552 + ₹40 = ₹592 <= ₹1,000) succeeds under the restored profile budget
    const allowedInNewChat=await request(app).post("/api/cart/items").set(headers)
      .send({dish_id:"D0062",quantity:1,conversation_id:reset.body.conversation_id});
    expect(allowedInNewChat.status).toBe(201);
    expect(allowedInNewChat.body.items[0].quantity).toBe(3);
    expect(allowedInNewChat.body.total).toBe(592);
    expect((await request(app).get("/api/profile").set(headers)).body.budget).toBe(1000);
  });

  it("supports enriched order list, details, tracking, cancellation, reorder validation, and user isolation",async()=>{
    const app=createApp();
    const r3=await request(app).get("/api/restaurants/R003");
    const userAToken=await token("veg",[],r3.body.city,1000);
    const userBToken=await token("veg",[],r3.body.city,1000);
    const userA={Authorization:`Bearer ${userAToken}`};
    const userB={Authorization:`Bearer ${userBToken}`};
    await request(app).put("/api/profile").set(userA).send({city:r3.body.city,lat:r3.body.lat,lng:r3.body.lng,address:"12 MG Road"});
    await request(app).put("/api/profile").set(userB).send({city:r3.body.city,lat:r3.body.lat,lng:r3.body.lng,address:"99 Brigade Road"});

    // Empty state for new user
    expect((await request(app).get("/api/orders").set(userA)).body).toEqual([]);

    // Place Order 1 (active)
    await request(app).post("/api/cart/items").set(userA).send({dish_id:"D0062",quantity:1});
    const prev1=await request(app).post("/api/orders/preview").set(userA).send({});
    const order1=await request(app).post("/api/orders").set(userA).send({confirmation_id:prev1.body.confirmation_id});
    expect(order1.status).toBe(201);

    // Place Order 2 and cancel it
    await request(app).post("/api/cart/items").set(userA).send({dish_id:"D0062",quantity:2});
    const prev2=await request(app).post("/api/orders/preview").set(userA).send({});
    const order2=await request(app).post("/api/orders").set(userA).send({confirmation_id:prev2.body.confirmation_id});
    expect(order2.status).toBe(201);
    const cancelled=await request(app).post(`/api/orders/${order2.body.id}/cancel`).set(userA).send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");

    // GET /api/orders returns enriched orders belonging strictly to userA (active + cancelled)
    const listA=await request(app).get("/api/orders").set(userA);
    expect(listA.status).toBe(200);
    expect(listA.body).toHaveLength(2);
    const listedActive=listA.body.find((o:any)=>o.id===order1.body.id);
    const listedCancelled=listA.body.find((o:any)=>o.id===order2.body.id);
    expect(listedActive.restaurant_name).toBe(r3.body.name);
    expect(listedActive.items).toHaveLength(1);
    expect(listedActive.items[0]).toMatchObject({dish_id:"D0062",quantity:1,unit_price:184,current_price:184});
    expect(listedActive.subtotal).toBe(184);
    expect(listedActive.delivery_fee).toBe(40);
    expect(listedActive.total).toBe(224);
    expect(listedActive.history.map((h:any)=>h.status)).toEqual(["PLACED"]);
    expect(listedCancelled.status).toBe("CANCELLED");
    expect(listedCancelled.history.map((h:any)=>h.status)).toEqual(["PLACED","CANCELLED"]);

    // User isolation: userB cannot list, view details, or cancel userA's orders
    expect((await request(app).get("/api/orders").set(userB)).body).toEqual([]);
    expect((await request(app).get(`/api/orders/${order1.body.id}`).set(userB)).status).toBe(404);
    expect((await request(app).post(`/api/orders/${order1.body.id}/cancel`).set(userB).send({})).status).toBe(404);

    // Individual order details and tracking return latest backend status
    const detail=await request(app).get(`/api/orders/${order1.body.id}`).set(userA);
    expect(detail.status).toBe(200);
    expect(detail.body.id).toBe(order1.body.id);
    expect(detail.body.status).toBe("PLACED");

    // Reorder adds items to cart after validating restrictions (does NOT auto-place)
    const ordersBeforeReorder=(await request(app).get("/api/orders").set(userA)).body.length;
    const reorder=await request(app).post("/api/cart/items").set(userA)
      .send({dish_id:detail.body.items[0].dish_id,quantity:detail.body.items[0].quantity});
    expect(reorder.status).toBe(201);
    expect(reorder.body.items[0].id).toBe("D0062");
    expect(reorder.body.total).toBe(224);
    expect((await request(app).get("/api/orders").set(userA)).body.length).toBe(ordersBeforeReorder);

    // Reorder enforces updated allergen restrictions (soy allergen blocks D0062)
    await request(app).delete("/api/cart").set(userA);
    await request(app).put("/api/profile").set(userA).send({allergens:["soy"]});
    const blockedReorder=await request(app).post("/api/cart/items").set(userA)
      .send({dish_id:detail.body.items[0].dish_id,quantity:detail.body.items[0].quantity});
    expect(blockedReorder.status).toBe(400);
    expect(blockedReorder.body.error.toLowerCase()).toContain("soy");
    expect((await request(app).get("/api/cart").set(userA)).body.items).toHaveLength(0);
  });
});
