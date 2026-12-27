import fs from "node:fs";
import path from "node:path";
import { db } from "../data/db.js";

const candidates=[path.resolve(process.cwd(),"dataset"),path.resolve(process.cwd(),"../dataset"),path.resolve(process.cwd(),"../../dataset")];
const datasetDir=candidates.find(p=>fs.existsSync(path.join(p,"restaurants.json")))!;
const restaurants = JSON.parse(fs.readFileSync(path.join(datasetDir, "restaurants.json"), "utf8"));
const dishes = JSON.parse(fs.readFileSync(path.join(datasetDir, "dishes.json"), "utf8"));

db.exec("BEGIN");
try {
  for (const r of restaurants) {
    db.prepare(`INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,city=excluded.city,
      cuisine=excluded.cuisine,description=excluded.description,lat=excluded.lat,lng=excluded.lng,
      rating=excluded.rating,open_hours=excluded.open_hours,is_open=excluded.is_open,price_band=excluded.price_band`)
      .run(r.id,r.name,r.city,r.cuisine,r.description,r.lat,r.lng,r.rating,r.open_hours,r.is_open ? 1 : 0,r.price_band);
  }
  for (const d of dishes) {
    db.prepare(`INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET restaurant_id=excluded.restaurant_id,name=excluded.name,
      veg_type=excluded.veg_type,jain_friendly=excluded.jain_friendly,spice_level=excluded.spice_level,
      allergens=excluded.allergens,price=excluded.price,prep_minutes=excluded.prep_minutes,rating=excluded.rating`)
      .run(d.id,d.restaurant_id,d.name,d.veg_type,d.jain_friendly ? 1 : 0,d.spice_level,JSON.stringify(d.allergens ?? []),d.price,d.prep_minutes,d.rating);
  }
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
const restaurantCount = (db.prepare("SELECT COUNT(*) AS count FROM restaurants").get() as {count:number}).count;
const dishCount = (db.prepare("SELECT COUNT(*) AS count FROM dishes").get() as {count:number}).count;
console.log(`Seed complete: ${restaurantCount} restaurants, ${dishCount} dishes`);
