import crypto from "node:crypto";
import { v4 as uuid } from "uuid";
import { db } from "../data/db.js";
import { activeBudgetFor } from "./conversation.js";

type AnyRow = Record<string, any>;
export const DELIVERY_FEE=40;
export type DeliveryLocation={
  city:string;
  supported:boolean;
  supportedCities:string[];
  lat?:number;
  lng?:number;
  source?:"address_coordinates"|"city_center";
  radiusKm:number;
};

export function profileFor(userId: string): AnyRow | undefined {
  return db.prepare("SELECT * FROM profiles WHERE user_id=?").get(userId) as AnyRow | undefined;
}

export function updateProfileBudget(userId:string,budget:number) {
  if(!Number.isInteger(budget)||budget<=0||budget>1000000)throw Object.assign(new Error("Profile budget must be an integer between ₹1 and ₹1,000,000"),{status:400});
  const result=db.prepare("UPDATE profiles SET budget=?,budget_configured=1,updated_at=CURRENT_TIMESTAMP WHERE user_id=?").run(budget,userId);
  if(!result.changes)throw Object.assign(new Error("User profile is required"),{status:404});
}

export function normalize(value: string) {
  const normalized=value.toLowerCase().replace(/[\s-]+/g, "_");
  const aliases:Record<string,string>={peanuts:"peanut",eggs:"egg",tree_nuts:"tree_nut"};
  return aliases[normalized]||normalized;
}

export function haversine(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = (n: number) => n * Math.PI / 180;
  const dLat = rad(lat2-lat1), dLng = rad(lng2-lng1);
  const a = Math.sin(dLat/2)**2 + Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLng/2)**2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function deliveryRadiusKm() {
  const radius=Number(process.env.DELIVERY_RADIUS_KM||15);
  if(!Number.isFinite(radius)||radius<=0)throw new Error("DELIVERY_RADIUS_KM must be a positive number");
  return radius;
}

function coordinatesAreValid(lat:unknown,lng:unknown):lat is number {
  if(lat==null||lng==null||lat===""||lng==="")return false;
  const latitude=Number(lat),longitude=Number(lng);
  return Number.isFinite(latitude)&&Number.isFinite(longitude)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180;
}

function supportedCities() {
  return (db.prepare("SELECT DISTINCT city FROM restaurants ORDER BY city").all() as AnyRow[]).map(row=>String(row.city));
}

function inferCityFromAddress(address:string,cities:string[]) {
  const lower=address.toLowerCase();
  const matched=cities.find(city=>new RegExp(`(^|[^a-z])${city.replace(/[.*+?^${}()|[\]\\]/g,"\\$&").toLowerCase()}([^a-z]|$)`).test(lower));
  if(matched)return matched;
  return address.split(/[,;]/).map(value=>value.trim()).filter(Boolean).at(-1)||"";
}

export function resolveDeliveryLocation(userId:string):DeliveryLocation {
  const profile=profileFor(userId);
  const cities=supportedCities();
  const savedCity=String(profile?.city||"").trim();
  const address=String(profile?.address||"").trim();
  const cityCandidate=savedCity||inferCityFromAddress(address,cities);
  const city=cities.find(value=>value.toLowerCase()===cityCandidate.toLowerCase())||cityCandidate;
  const supported=cities.some(value=>value.toLowerCase()===city.toLowerCase());
  const base={city,supported,supportedCities:cities,radiusKm:deliveryRadiusKm()};
  if(!supported)return base;

  if(coordinatesAreValid(profile?.lat,profile?.lng)){
    return {...base,lat:Number(profile?.lat),lng:Number(profile?.lng),source:"address_coordinates"};
  }
  const center=db.prepare(`SELECT AVG(lat) AS lat,AVG(lng) AS lng FROM restaurants
    WHERE LOWER(city)=LOWER(?) AND lat IS NOT NULL AND lng IS NOT NULL`).get(city) as AnyRow;
  if(!coordinatesAreValid(center?.lat,center?.lng))return base;
  return {...base,lat:Number(center.lat),lng:Number(center.lng),source:"city_center"};
}

export function restaurantDistanceKm(location:DeliveryLocation,restaurant:AnyRow) {
  if(location.lat==null||location.lng==null||!coordinatesAreValid(restaurant?.lat,restaurant?.lng))return null;
  return haversine(location.lat,location.lng,Number(restaurant.lat),Number(restaurant.lng));
}

export function isRestaurantServiceable(userId:string,restaurant:AnyRow) {
  const location=resolveDeliveryLocation(userId);
  if(!location.supported||!location.source||String(restaurant?.city||"").toLowerCase()!==location.city.toLowerCase())return false;
  const distance=restaurantDistanceKm(location,restaurant);
  return distance!=null&&distance<=location.radiusKm;
}

export function deliveryAvailabilityForUser(userId:string) {
  const location=resolveDeliveryLocation(userId);
  if(!location.supported)return {...location,status:"unsupported_city" as const,available:false,nearbyRestaurantCount:0};
  if(!location.source)return {...location,status:"location_unavailable" as const,available:false,nearbyRestaurantCount:0};
  const rows=db.prepare("SELECT city,lat,lng FROM restaurants WHERE LOWER(city)=LOWER(?)").all(location.city) as AnyRow[];
  const nearbyRestaurantCount=rows.filter(restaurant=>{
    const distance=restaurantDistanceKm(location,restaurant);
    return distance!=null&&distance<=location.radiusKm;
  }).length;
  return {...location,status:nearbyRestaurantCount?"available" as const:"no_restaurants_nearby" as const,
    available:nearbyRestaurantCount>0,nearbyRestaurantCount};
}

export function estimatedEta(dishPrep:number,restaurant:AnyRow,location:DeliveryLocation):number|null {
  const distance=restaurantDistanceKm(location,restaurant);
  if(distance==null||distance>location.radiusKm)return null;
  const speed=Number(process.env.TRAVEL_SPEED_KMH||30);
  if(!Number.isFinite(speed)||speed<=0)throw new Error("TRAVEL_SPEED_KMH must be a positive number");
  return Math.ceil(Number(dishPrep)+(distance/speed)*60);
}

export function validateDish(userId: string, dish: AnyRow) {
  const profile = profileFor(userId);
  if (!profile) return "User profile is required";
  if (profile.diet === "veg" && dish.veg_type !== "veg") return "Dish conflicts with vegetarian diet";
  if (profile.diet === "jain" && !dish.jain_friendly) return "Dish is not Jain-friendly";
  if (profile.diet === "eggetarian" && dish.veg_type === "nonveg") return "Dish conflicts with eggetarian diet";
  const allergens: string[] = JSON.parse(dish.allergens || "[]");
  const forbidden: string[] = JSON.parse(profile.allergens || "[]");
  const conflict = allergens.map(normalize).find(a => forbidden.map(normalize).includes(a));
  if (conflict) return `Dish contains allergen: ${conflict}`;
  return null;
}

export function searchRestaurants(filters: AnyRow = {}) {
  let sql = "SELECT * FROM restaurants WHERE 1=1";
  const params: any[] = [];
  if (filters.city) { sql += " AND LOWER(city)=LOWER(?)"; params.push(filters.city); }
  if (filters.cuisine) { sql += " AND LOWER(cuisine)=LOWER(?)"; params.push(filters.cuisine); }
  if (filters.min_rating) { sql += " AND rating>=?"; params.push(Number(filters.min_rating)); }
  let rows = db.prepare(sql).all(...params) as AnyRow[];
  if (filters.diet || filters.max_price || filters.spice_level || filters.allergens) {
    rows = rows.filter(r => {
      const dishes = db.prepare("SELECT * FROM dishes WHERE restaurant_id=?").all(r.id) as AnyRow[];
      return dishes.some(d => {
        if (filters.diet === "veg" && d.veg_type !== "veg") return false;
        if (filters.diet === "jain" && !d.jain_friendly) return false;
        if (filters.diet === "eggetarian" && d.veg_type === "nonveg") return false;
        if (filters.max_price && d.price > Number(filters.max_price)) return false;
        if (filters.spice_level && d.spice_level !== Number(filters.spice_level)) return false;
        if (filters.allergens) {
          const wanted = (Array.isArray(filters.allergens) ? filters.allergens : [filters.allergens]).map(normalize);
          const dishAllergens = JSON.parse(d.allergens || "[]").map(normalize);
          if (wanted.some((a: string) => dishAllergens.includes(a))) return false;
        }
        return true;
      });
    });
  }
  return rows.filter(r => r.is_open).sort((a,b)=>Number(b.rating)-Number(a.rating)).map(r => ({
    ...r, is_open: Boolean(r.is_open),
    description: r.description
  }));
}

export function searchRestaurantsForUser(userId:string,filters:AnyRow={}) {
  const location=resolveDeliveryLocation(userId);
  if(!location.supported||!location.source||filters.city&&String(filters.city).trim().toLowerCase()!==location.city.toLowerCase())return [];
  let sql="SELECT * FROM restaurants WHERE 1=1";
  const params:any[]=[];
  sql+=" AND LOWER(city)=LOWER(?)";params.push(location.city);
  sql+=" AND is_open=1";
  if(filters.cuisine){sql+=" AND LOWER(cuisine)=LOWER(?)";params.push(filters.cuisine);}
  if(filters.excludedCuisines?.length){
    sql+=` AND LOWER(cuisine) NOT IN (${filters.excludedCuisines.map(()=>"?").join(",")})`;
    params.push(...filters.excludedCuisines.map((cuisine:string)=>cuisine.toLowerCase()));
  }
  if(filters.min_rating!=null){sql+=" AND rating>=?";params.push(Number(filters.min_rating));}
  let restaurants=db.prepare(sql).all(...params) as AnyRow[];
  const dishes=searchDishes(userId,{
    cuisine:filters.cuisine,ingredients:filters.ingredients,dishTerms:filters.dishTerms,
    excludedTerms:filters.excludedTerms,excludedCategories:filters.excludedCategories,
    excludedCuisines:filters.excludedCuisines,restaurantIds:filters.restaurantIds,
    diet:filters.diet, max_price:filters.max_price, min_price:filters.min_price,
    min_spice_level:filters.min_spice_level,max_spice_level:filters.max_spice_level,max_eta:filters.max_eta,
    allergens:filters.allergens,conversationContext:filters.conversationContext,limit:3000
  });
  const counts=new Map<string,number>();
  for(const dish of dishes)counts.set(dish.restaurant_id,(counts.get(dish.restaurant_id)||0)+1);
  restaurants=restaurants.filter(r=>{
    const distance=restaurantDistanceKm(location,r);
    return counts.has(r.id)&&distance!=null&&distance<=location.radiusKm;
  }).map(r=>({
    ...r,is_open:Boolean(r.is_open),dish_count:counts.get(r.id)||0,
    distance_km:restaurantDistanceKm(location,r),location_approximate:location.source==="city_center"
  }));
  return restaurants.sort((a,b)=>{
    if(a.distance_km!=null&&b.distance_km!=null)return a.distance_km-b.distance_km||Number(b.rating)-Number(a.rating);
    return Number(b.is_open)-Number(a.is_open)||Number(b.rating)-Number(a.rating)||Number(a.price_band)-Number(b.price_band)||String(a.id).localeCompare(String(b.id));
  });
}

export function searchDishes(userId: string, filters: AnyRow = {}) {
  const location=resolveDeliveryLocation(userId);
  if(!location.supported||!location.source||filters.city&&String(filters.city).trim().toLowerCase()!==location.city.toLowerCase())return [];
  let sql = `SELECT d.*,r.name AS restaurant_name,r.city,r.cuisine,r.lat,r.lng,r.rating AS restaurant_rating,
    r.is_open,r.description AS restaurant_description
    FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE ${filters.includeClosed?"1=1":"r.is_open=1"}`;
  const params: any[] = [];
  sql+=" AND LOWER(r.city)=LOWER(?)";
  params.push(location.city);
  if(Array.isArray(filters.restaurantIds)&&filters.restaurantIds.length){
    sql+=` AND r.id IN (${filters.restaurantIds.map(()=>"?").join(",")})`;
    params.push(...filters.restaurantIds);
  }
  if (filters.cuisine) { sql += " AND LOWER(r.cuisine)=LOWER(?)"; params.push(filters.cuisine); }
  if(filters.excludedCuisines?.length){
    sql+=` AND LOWER(r.cuisine) NOT IN (${filters.excludedCuisines.map(()=>"?").join(",")})`;
    params.push(...filters.excludedCuisines.map((cuisine:string)=>cuisine.toLowerCase()));
  }
  if (filters.min_price != null) { sql += " AND d.price>=?"; params.push(Number(filters.min_price)); }
  if (filters.max_price != null) { sql += " AND d.price<=?"; params.push(Number(filters.max_price)); }
  if (filters.min_rating != null) { sql += " AND d.rating>=?"; params.push(Number(filters.min_rating)); }
  if (filters.spice_level != null) { sql += " AND d.spice_level=?"; params.push(Number(filters.spice_level)); }
  if (filters.min_spice_level != null) { sql += " AND d.spice_level>=?"; params.push(Number(filters.min_spice_level)); }
  if (filters.max_spice_level != null) { sql += " AND d.spice_level<=?"; params.push(Number(filters.max_spice_level)); }
  const rows = db.prepare(sql).all(...params) as AnyRow[];
  const profile=profileFor(userId);
  const forbidden = [...(filters.allergens ?? []), ...JSON.parse(String(profile?.allergens || "[]"))].map(normalize);
  const excluded = (filters.excludedTerms ?? []).map(normalize);
  const budget = filters.max_price ?? activeBudgetFor(userId,undefined,filters.conversationContext);
  const cartSubtotal=Number((db.prepare(`SELECT COALESCE(SUM(ci.quantity*d.price),0) AS subtotal FROM carts c
    LEFT JOIN cart_items ci ON ci.cart_id=c.id LEFT JOIN dishes d ON d.id=ci.dish_id WHERE c.user_id=?`).get(userId) as AnyRow)?.subtotal||0);
  const normalizedDiet = filters.diet;
  const ranked: AnyRow[] = rows.filter(d => {
    if(!profile)return false;
    const distance=restaurantDistanceKm(location,d);
    if(distance==null||distance>location.radiusKm)return false;
    if(profile.diet==="veg"&&d.veg_type!=="veg")return false;
    if(profile.diet==="jain"&&!d.jain_friendly)return false;
    if(profile.diet==="eggetarian"&&d.veg_type==="nonveg")return false;
    if (normalizedDiet === "veg" && d.veg_type !== "veg") return false;
    if (normalizedDiet === "nonveg" && d.veg_type !== "nonveg") return false;
    if (normalizedDiet === "jain" && !d.jain_friendly) return false;
    if (normalizedDiet === "eggetarian" && d.veg_type === "nonveg") return false;
    if (budget != null && cartSubtotal+Number(d.price)+DELIVERY_FEE > Number(budget)) return false;
    if (excluded.some((term:string) => normalize(d.name).includes(term))) return false;
    if((filters.excludedCategories||[]).some((category:string)=>{
      if(category==="sweets")return /\b(sweet|dessert|halwa|gulab jamun|rasgulla|kheer|ladoo|laddu|jalebi|barfi|payasam|pudding|ice cream|brownie|cake)\b/i.test(d.name);
      return false;
    }))return false;
    const allergens = JSON.parse(String(d.allergens || "[]")).map(normalize);
    if (forbidden.some((a:string) => allergens.includes(a))) return false;
    const eta=estimatedEta(d.prep_minutes,d,location);
    if(eta==null)return false;
    if (filters.max_eta != null && eta > Number(filters.max_eta)) return false;
    if(filters.ingredients?.some((ingredient:string)=>!normalize(d.name).includes(normalize(ingredient))))return false;
    if(filters.dishTerms?.some((term:string)=>!normalize(d.name).includes(normalize(term))))return false;
    if(filters.mainCourse&&!/\b(biryani|curry|rice|noodles|thali|pizza|pasta|paratha|dosa|dal|paneer|chicken|fish|burger|wrap|sandwich|fried|manchurian)\b/i.test(d.name))return false;
    return true;
  }).map(d => ({
    ...d,
    jain_friendly:Boolean(d.jain_friendly),
    is_open:Boolean(d.is_open),
    allergens:JSON.parse(String(d.allergens || "[]")),
    distance_km:restaurantDistanceKm(location,d),
    location_approximate:location.source==="city_center",
    eta_minutes:estimatedEta(d.prep_minutes,d,location),
    eta_is_approximate:location.source==="city_center"
  }));
  const rankedResults=ranked.sort((a,b) => {
    const queryTerms = String(filters.query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const score = (dish:AnyRow) => {
      const lower=dish.name.toLowerCase();
      const exact=String(filters.query||"").trim().toLowerCase()===lower?20:0;
      const terms=queryTerms.reduce((sum:number,term:string)=>sum+(term.length>2&&lower.includes(term)?3:dish.cuisine.toLowerCase().includes(term)?2:0),0);
      const ingredientMatch=(filters.ingredients||[]).reduce((sum:number,term:string)=>sum+(lower.includes(String(term).toLowerCase())?8:0),0);
      const nameMatch=(filters.dishTerms||[]).reduce((sum:number,term:string)=>sum+(lower.includes(String(term).toLowerCase())?6:0),0);
      return exact+terms+ingredientMatch+nameMatch;
    };
    const priceFit=budget==null?0:Number(a.price)-Number(b.price);
    const spiceFit=filters.min_spice_level?Number(b.spice_level)-Number(a.spice_level):0;
    return score(b)-score(a)||spiceFit||Number(b.rating)-Number(a.rating)||Number(b.restaurant_rating)-Number(a.restaurant_rating)||priceFit||Number(a.eta_minutes)-Number(b.eta_minutes)||String(a.id).localeCompare(String(b.id));
  });
  const unique=new Map<string,AnyRow>();
  for(const dish of rankedResults){
    const key=[dish.restaurant_id,normalize(dish.name),dish.price,dish.spice_level,[...dish.allergens].map(normalize).sort().join(",")].join("|");
    if(!unique.has(key))unique.set(key,dish);
  }
  const results=[...unique.values()];
  if(filters.offset!=null||filters.limit!=null){
    const offset=Math.max(0,Number(filters.offset||0));
    const limit=Math.max(1,Number(filters.limit||20));
    return results.slice(offset,offset+limit);
  }
  return results;
}

export function getMenu(restaurantId: string): AnyRow {
  const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(restaurantId) as AnyRow | undefined;
  if (!restaurant) throw Object.assign(new Error("Restaurant not found"), { status: 404 });
  const dishes = db.prepare("SELECT * FROM dishes WHERE restaurant_id=?").all(restaurantId) as AnyRow[];
  return { ...restaurant, is_open:Boolean(restaurant.is_open), dishes:dishes.map(d => ({...d, jain_friendly:Boolean(d.jain_friendly), allergens:JSON.parse(d.allergens || "[]")})) };
}

export function getMenuForUser(userId:string,restaurantId:string,conversationContext?:unknown):AnyRow {
  const menu=getMenu(restaurantId);
  if(!isRestaurantServiceable(userId,menu)){
    throw Object.assign(new Error("This restaurant is outside your delivery area"),{status:409,code:"DELIVERY_UNAVAILABLE"});
  }
  const dishes=searchDishes(userId,{restaurantIds:[restaurantId],includeClosed:true,conversationContext});
  return {...menu,dishes};
}

function cartFor(userId: string) {
  let cart = db.prepare("SELECT * FROM carts WHERE user_id=?").get(userId) as AnyRow | undefined;
  if (!cart) {
    const id = uuid();
    db.prepare("INSERT INTO carts(id,user_id) VALUES (?,?)").run(id,userId);
    cart = db.prepare("SELECT * FROM carts WHERE user_id=?").get(userId) as AnyRow;
  }
  return cart;
}

export function viewCart(userId: string): {items:AnyRow[]; subtotal:number; delivery_fee:number; total:number; estimated_delivery_time:number|null; estimated_delivery_time_approximate:boolean; is_deliverable:boolean} {
  const cart = cartFor(userId);
  const items: AnyRow[] = db.prepare(`SELECT ci.id AS cart_item_id,ci.quantity,d.*,r.name AS restaurant_name,r.city,r.is_open,r.lat,r.lng
    FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id JOIN restaurants r ON r.id=d.restaurant_id
    WHERE ci.cart_id=? ORDER BY ci.rowid`).all(cart.id) as AnyRow[];
  const location=resolveDeliveryLocation(userId);
  const itemsWithDelivery:AnyRow[]=items.map(item=>{
    const distance=restaurantDistanceKm(location,item);
    const isDeliverable=location.supported&&location.source!=null&&String(item.city||"").toLowerCase()===location.city.toLowerCase()&&distance!=null&&distance<=location.radiusKm;
    return {...item,distance_km:distance,is_deliverable:isDeliverable,
      eta_minutes:isDeliverable?estimatedEta(item.prep_minutes,item,location):null,
      eta_is_approximate:isDeliverable&&location.source==="city_center"};
  });
  const subtotal = items.reduce((sum,i) => sum+i.price*i.quantity,0);
  const isDeliverable=itemsWithDelivery.every(item=>item.is_deliverable);
  const maxEta=items.length&&isDeliverable?Math.max(...itemsWithDelivery.map(item=>Number(item.eta_minutes))):0;
  return { items:itemsWithDelivery.map(i => ({...i,allergens:JSON.parse(i.allergens||"[]"),is_open:Boolean(i.is_open)})),
    subtotal, delivery_fee: subtotal ? DELIVERY_FEE : 0, total:subtotal ? subtotal+DELIVERY_FEE : 0,
    estimated_delivery_time:maxEta||null,
    estimated_delivery_time_approximate:items.length>0&&isDeliverable&&location.source==="city_center",
    is_deliverable:isDeliverable };
}

export function addToCart(userId: string, dishId: string, quantity: number, explicitBudget?: number, requestId?:string) {
  if (!Number.isInteger(quantity) || quantity < 1) throw Object.assign(new Error("Quantity must be at least 1"), { status:400 });
  const prior=requestId?db.prepare("SELECT dish_id,quantity FROM cart_add_requests WHERE user_id=? AND request_id=?").get(userId,requestId) as AnyRow|undefined:undefined;
  if(prior){
    if(prior.dish_id!==dishId||Number(prior.quantity)!==quantity)throw Object.assign(new Error("Idempotency key was already used for a different cart action"),{status:409});
    return viewCart(userId);
  }
  const dish = db.prepare("SELECT * FROM dishes WHERE id=?").get(dishId) as AnyRow | undefined;
  if (!dish) throw Object.assign(new Error("Dish not found"), {status:404});
  const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(dish.restaurant_id) as AnyRow;
  if(!isRestaurantServiceable(userId,restaurant))throw Object.assign(new Error("This restaurant is outside your delivery area"),{status:409,code:"DELIVERY_UNAVAILABLE"});
  if (!restaurant.is_open) throw Object.assign(new Error("Restaurant is closed"), {status:409});
  const violation = validateDish(userId,dish);
  if (violation) throw Object.assign(new Error(violation), {status:400, code:"CONSTRAINT_VIOLATION"});
  db.exec("BEGIN IMMEDIATE");
  try{
    const repeated=requestId?db.prepare("SELECT dish_id,quantity FROM cart_add_requests WHERE user_id=? AND request_id=?").get(userId,requestId) as AnyRow|undefined:undefined;
    if(repeated){
      db.exec("ROLLBACK");
      if(repeated.dish_id!==dishId||Number(repeated.quantity)!==quantity)throw Object.assign(new Error("Idempotency key was already used for a different cart action"),{status:409});
      return viewCart(userId);
    }
    const cart = viewCart(userId);
    const budget = activeBudgetFor(userId,explicitBudget);
    const existing=cart.items.find(item=>item.id===dishId);
    const newSubtotal=cart.subtotal+dish.price*quantity;
    const newTotal=newSubtotal+DELIVERY_FEE;
    if (budget != null && newTotal > budget) {
      const message=existing
        ? `Adding ${quantity} more ${dish.name} (already ${existing.quantity} in cart, current total ₹${cart.total}) would make quantity ${existing.quantity+quantity} with a final payable amount of ₹${newTotal} (food subtotal ₹${newSubtotal} + delivery fee ₹${DELIVERY_FEE}), above your final order budget of ₹${budget}`
        : `Adding ${dish.name} would make the final payable amount ₹${newTotal} (food subtotal ₹${newSubtotal} + delivery fee ₹${DELIVERY_FEE}), above your final order budget of ₹${budget}`;
      throw Object.assign(new Error(message), {status:400, code:"BUDGET_EXCEEDED"});
    }
    db.prepare(`INSERT INTO cart_items(id,cart_id,dish_id,quantity) VALUES(?,?,?,?)
      ON CONFLICT(cart_id,dish_id) DO UPDATE SET quantity=quantity+excluded.quantity`)
      .run(uuid(),cartFor(userId).id,dishId,quantity);
    if(requestId)db.prepare("INSERT INTO cart_add_requests(user_id,request_id,dish_id,quantity) VALUES(?,?,?,?)").run(userId,requestId,dishId,quantity);
    db.prepare("UPDATE confirmations SET used=1 WHERE user_id=? AND used=0").run(userId);
    db.prepare("UPDATE carts SET updated_at=CURRENT_TIMESTAMP WHERE user_id=?").run(userId);
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  return viewCart(userId);
}

export function updateCartItem(userId: string, itemId: string, quantity: number, explicitBudget?:number) {
  if (!Number.isInteger(quantity) || quantity < 1) throw Object.assign(new Error("Quantity must be at least 1"), {status:400});
  db.exec("BEGIN IMMEDIATE");
  try{
    const cart = cartFor(userId);
    const owned = db.prepare("SELECT * FROM cart_items WHERE id=? AND cart_id=?").get(itemId,cart.id);
    if (!owned) throw Object.assign(new Error("Cart item not found"), {status:404});
    const dish = db.prepare("SELECT * FROM dishes WHERE id=?").get(owned.dish_id) as AnyRow;
    const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(dish.restaurant_id) as AnyRow;
    if (!restaurant.is_open) throw Object.assign(new Error("Restaurant is closed"), {status:409});
    const violation = validateDish(userId,dish);
    if (violation) throw Object.assign(new Error(violation), {status:400,code:"CONSTRAINT_VIOLATION"});
    if(!isRestaurantServiceable(userId,restaurant))throw Object.assign(new Error("This restaurant is outside your delivery area"),{status:409,code:"DELIVERY_UNAVAILABLE"});
    const currentCart = viewCart(userId);
    const newSubtotal = currentCart.subtotal - Number(dish.price)*Number(owned.quantity) + Number(dish.price)*quantity;
    const cartTotal = newSubtotal + DELIVERY_FEE;
    const budget = activeBudgetFor(userId,explicitBudget);
    if (budget != null && cartTotal > budget) {
      throw Object.assign(new Error(`Updating ${dish.name} to quantity ${quantity} would make the final payable amount ₹${cartTotal} (food subtotal ₹${newSubtotal} + delivery fee ₹${DELIVERY_FEE}), above your final order budget of ₹${budget}`), {status:400,code:"BUDGET_EXCEEDED"});
    }
    db.prepare("UPDATE cart_items SET quantity=? WHERE id=?").run(quantity,itemId);
    db.prepare("UPDATE confirmations SET used=1 WHERE user_id=? AND used=0").run(userId);
    db.prepare("UPDATE carts SET updated_at=CURRENT_TIMESTAMP WHERE user_id=?").run(userId);
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  return viewCart(userId);
}

export function removeCartItem(userId: string, itemId: string) {
  const cart = cartFor(userId);
  const result = db.prepare("DELETE FROM cart_items WHERE id=? AND cart_id=?").run(itemId,cart.id);
  if (!result.changes) throw Object.assign(new Error("Cart item not found"), {status:404});
  db.prepare("UPDATE confirmations SET used=1 WHERE user_id=? AND used=0").run(userId);
  db.prepare("UPDATE carts SET updated_at=CURRENT_TIMESTAMP WHERE user_id=?").run(userId);
  return viewCart(userId);
}

export function clearCart(userId: string) {
  const cart = cartFor(userId);
  db.prepare("DELETE FROM cart_items WHERE cart_id=?").run(cart.id);
  db.prepare("UPDATE confirmations SET used=1 WHERE user_id=? AND used=0").run(userId);
  db.prepare("UPDATE carts SET updated_at=CURRENT_TIMESTAMP WHERE user_id=?").run(userId);
  return viewCart(userId);
}

export function previewOrder(userId: string, explicitBudget?:number) {
  const cart = viewCart(userId);
  if (!cart.items.length) throw Object.assign(new Error("Cart is empty"), {status:400});
  for (const item of cart.items) {
    const dish = db.prepare("SELECT * FROM dishes WHERE id=?").get(item.id) as AnyRow | undefined;
    const violation = dish ? validateDish(userId,dish) : "Dish unavailable";
    if (violation) throw Object.assign(new Error(violation), {status:400, code:"CONSTRAINT_VIOLATION"});
    const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(item.restaurant_id) as AnyRow;
    if (!restaurant?.is_open) throw Object.assign(new Error("A restaurant in the cart is closed"), {status:409});
    if(!isRestaurantServiceable(userId,restaurant))throw Object.assign(new Error("A restaurant in the cart is outside your delivery area"),{status:409,code:"DELIVERY_UNAVAILABLE"});
  }
  const budget = activeBudgetFor(userId,explicitBudget);
  if (budget != null && cart.total > budget) {
    throw Object.assign(new Error(`Final payable amount ₹${cart.total} exceeds your final order budget ₹${budget}`), {status:400, code:"BUDGET_EXCEEDED"});
  }
  const profile = profileFor(userId);
  const location = resolveDeliveryLocation(userId);
  const deliveryAddress = String(profile?.address || "").trim() || null;
  const deliveryCity = String(profile?.city || location.city || "").trim() || null;
  const warnings: string[] = [];
  if (cart.total > 2000) {
    warnings.push("This order exceeds ₹2,000 and requires explicit reconfirmation before placement.");
  }
  if (cart.estimated_delivery_time_approximate) {
    warnings.push("ETA is approximate because exact delivery coordinates are not set in your profile.");
  }
  if (!deliveryAddress) {
    warnings.push("No street address is saved in your profile. Please verify your delivery location before confirming.");
  }
  const raw = crypto.randomBytes(32).toString("hex");
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  const ttl = Number(process.env.CONFIRMATION_TTL_MINUTES || 10);
  const expiresAt = new Date(Date.now()+ttl*60*1000).toISOString();
  const snapshot = JSON.stringify(cart.items.map(i => ({dish_id:i.id,quantity:i.quantity,price:i.price})).sort((a,b)=>a.dish_id.localeCompare(b.dish_id)));
  db.prepare("UPDATE confirmations SET used=1 WHERE user_id=? AND used=0").run(userId);
  db.prepare("INSERT INTO confirmations(id,user_id,hash,cart_snapshot,total,expires_at,used,budget_limit,budget_enforced) VALUES(?,?,?,?,?,?,0,?,?)")
    .run(uuid(),userId,hash,snapshot,cart.total,expiresAt,budget??null,budget==null?0:1);
  return { confirmation_id:raw, items:cart.items, subtotal:cart.subtotal, delivery_fee:cart.delivery_fee,
    total:cart.total, estimated_delivery_time:cart.estimated_delivery_time,
    estimated_delivery_time_approximate:cart.estimated_delivery_time_approximate,
    delivery_address:deliveryAddress, delivery_city:deliveryCity, warnings,
    expiry_time:expiresAt, requires_reconfirmation:cart.total>2000,budget_limit:budget??null,budget_applies_to:"final_payable" };
}

export function placeOrder(userId: string, confirmationId: string) {
  const hash = crypto.createHash("sha256").update(confirmationId).digest("hex");
  const confirmation = db.prepare("SELECT * FROM confirmations WHERE hash=? AND user_id=?").get(hash,userId) as AnyRow | undefined;
  if (!confirmation) throw Object.assign(new Error("Invalid confirmation ID"), {status:400, code:"INVALID_CONFIRMATION"});
  if (confirmation.used) throw Object.assign(new Error("Confirmation ID has already been used"), {status:400, code:"CONFIRMATION_REUSED"});
  if (new Date(confirmation.expires_at).getTime() < Date.now()) throw Object.assign(new Error("Confirmation ID has expired"), {status:400, code:"CONFIRMATION_EXPIRED"});
  const cart = viewCart(userId);
  const currentSnapshot = JSON.stringify(cart.items.map(i => ({dish_id:i.id,quantity:i.quantity,price:i.price})).sort((a,b)=>a.dish_id.localeCompare(b.dish_id)));
  if (currentSnapshot !== confirmation.cart_snapshot) throw Object.assign(new Error("Cart changed after preview"), {status:409, code:"CART_CHANGED"});
  if (cart.total !== confirmation.total) throw Object.assign(new Error("Preview total mismatch"), {status:409});
  if(confirmation.budget_enforced&&cart.total>Number(confirmation.budget_limit)){
    throw Object.assign(new Error(`Final payable amount ₹${cart.total} exceeds the previewed final order budget ₹${confirmation.budget_limit}`),{status:400,code:"BUDGET_EXCEEDED"});
  }
  for (const item of cart.items) {
    const dish = db.prepare("SELECT * FROM dishes WHERE id=?").get(item.id) as AnyRow;
    const violation = validateDish(userId,dish);
    if (violation) throw Object.assign(new Error(violation), {status:400});
    const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(dish.restaurant_id) as AnyRow;
    if (!restaurant.is_open) throw Object.assign(new Error("Restaurant is closed"), {status:409});
    if(!isRestaurantServiceable(userId,restaurant))throw Object.assign(new Error("A restaurant in the cart is outside your delivery area"),{status:409,code:"DELIVERY_UNAVAILABLE"});
  }
  db.exec("BEGIN");
  try {
    const orderId = uuid();
    db.prepare("INSERT INTO orders(id,user_id,subtotal,delivery_fee,total,status,estimated_delivery) VALUES(?,?,?,?,?,?,?)")
      .run(orderId,userId,cart.subtotal,cart.delivery_fee,cart.total,"PLACED",String(cart.estimated_delivery_time || ""));
    for (const item of cart.items) {
      db.prepare("INSERT INTO order_items(id,order_id,dish_id,quantity,unit_price) VALUES(?,?,?,?,?)")
        .run(uuid(),orderId,item.id,item.quantity,item.price);
    }
    db.prepare("INSERT INTO order_status_history(id,order_id,status) VALUES(?,?,?)").run(uuid(),orderId,"PLACED");
    db.prepare("UPDATE confirmations SET used=1 WHERE id=?").run(confirmation.id);
    clearCart(userId);
    db.exec("COMMIT");
    return getOrder(userId,orderId);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getOrder(userId: string, orderId: string): AnyRow {
  const order = db.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").get(orderId,userId) as AnyRow | undefined;
  if (!order) throw Object.assign(new Error("Order not found"), {status:404});
  const items = db.prepare(`SELECT oi.*,d.name,d.veg_type,d.allergens,d.price AS current_price,r.name AS restaurant_name,r.is_open AS restaurant_is_open
    FROM order_items oi JOIN dishes d ON d.id=oi.dish_id JOIN restaurants r ON r.id=d.restaurant_id
    WHERE oi.order_id=?`).all(orderId) as AnyRow[];
  const history = db.prepare("SELECT * FROM order_status_history WHERE order_id=? ORDER BY changed_at,rowid").all(orderId);
  const formattedItems: AnyRow[] = items.map(i=>({...i,allergens:JSON.parse(i.allergens||"[]"),restaurant_is_open:Boolean(i.restaurant_is_open)}));
  const restaurantNames = [...new Set(formattedItems.map(i=>String(i.restaurant_name)).filter(Boolean))];
  return {...order,restaurant_name:restaurantNames.join(", "),items:formattedItems,history};
}

export function listOrders(userId: string) {
  const rows = db.prepare("SELECT id FROM orders WHERE user_id=? ORDER BY created_at DESC, rowid DESC").all(userId) as {id:string}[];
  return rows.map(row=>getOrder(userId,row.id));
}

export function cancelOrder(userId: string, orderId: string) {
  const order = db.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").get(orderId,userId) as AnyRow | undefined;
  if (!order) throw Object.assign(new Error("Order not found"), {status:404});
  if(!["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED","CANCELLED"].includes(order.status)){
    throw Object.assign(new Error(`Invalid order status transition from ${order.status}`),{status:409,code:"INVALID_ORDER_TRANSITION"});
  }
  if (order.status === "DELIVERED" || order.status === "CANCELLED") throw Object.assign(new Error("Order cannot be cancelled"), {status:409});
  db.prepare("UPDATE orders SET status='CANCELLED',cancelled_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
  db.prepare("INSERT INTO order_status_history(id,order_id,status) VALUES(?,?,?)").run(uuid(),orderId,"CANCELLED");
  return getOrder(userId,orderId);
}

export function advanceOrder(userId: string, orderId: string) {
  db.exec("BEGIN IMMEDIATE");
  try{
    const order = db.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").get(orderId,userId) as AnyRow | undefined;
    if (!order) throw Object.assign(new Error("Order not found"), {status:404});
    if (order.status === "CANCELLED" || order.status === "DELIVERED"){
      db.exec("COMMIT");
      return getOrder(userId,orderId);
    }
    const states = ["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED"];
    const currentIndex=states.indexOf(order.status);
    if(currentIndex<0)throw Object.assign(new Error(`Invalid order status transition from ${order.status}`),{status:409,code:"INVALID_ORDER_TRANSITION"});
    const next=states[currentIndex+1];
    const updated=db.prepare("UPDATE orders SET status=? WHERE id=? AND user_id=? AND status=?").run(next,orderId,userId,order.status);
    if(!updated.changes)throw Object.assign(new Error("Order status changed concurrently"),{status:409,code:"INVALID_ORDER_TRANSITION"});
    db.prepare("INSERT INTO order_status_history(id,order_id,status) VALUES(?,?,?)").run(uuid(),orderId,next);
    db.exec("COMMIT");
    return getOrder(userId,orderId);
  }catch(error){db.exec("ROLLBACK");throw error;}
}
