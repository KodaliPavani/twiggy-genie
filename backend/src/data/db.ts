import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../../..");
dotenv.config({path:path.join(projectRoot,".env")});
const defaultDbPath=path.join(projectRoot,"backend","data","twiggy.db");
const legacyDbPaths=[
  path.join(projectRoot,"backend","backend","data","twiggy.db"),
  path.join(projectRoot,"mcp-server","backend","data","twiggy.db")
];
const databaseCandidates=[defaultDbPath,...legacyDbPaths];
const hasSeededRestaurants=(candidate:string)=>{
  if(!fs.existsSync(candidate))return false;
  const probe=new DatabaseSync(candidate);
  try{
    const table=probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='restaurants'").get();
    return Boolean(table)&&(probe.prepare("SELECT COUNT(*) AS count FROM restaurants").get() as {count:number}).count>0;
  }finally{probe.close();}
};
const hasApplicationData=(candidate:string)=>{
  if(!fs.existsSync(candidate))return false;
  const probe=new DatabaseSync(candidate);
  try{
    for(const tableName of ["users","restaurants","orders"]){
      const table=probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
      if(table&&(probe.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get() as {count:number}).count>0)return true;
    }
    return false;
  }finally{probe.close();}
};
const configuredDbPath=process.env.DATABASE_PATH?path.resolve(projectRoot,process.env.DATABASE_PATH):undefined;
// Older workspace-local launches created separate databases; prefer the populated one to keep REST and MCP on one store.
const dbPath=configuredDbPath||databaseCandidates.find(hasSeededRestaurants)||databaseCandidates.find(hasApplicationData)||defaultDbPath;
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
export const db = new DatabaseSync(dbPath);
db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY, diet TEXT NOT NULL, allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT, address TEXT, lat REAL, lng REAL, budget INTEGER, budget_configured INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE TABLE IF NOT EXISTS cart_add_requests (
  user_id TEXT NOT NULL, request_id TEXT NOT NULL, dish_id TEXT NOT NULL, quantity INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT,
  description TEXT, lat REAL, lng REAL, rating REAL, open_hours TEXT,
  is_open INTEGER NOT NULL, price_band INTEGER
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, name TEXT NOT NULL,
  veg_type TEXT NOT NULL, jain_friendly INTEGER NOT NULL, spice_level INTEGER,
  allergens TEXT NOT NULL DEFAULT '[]', price INTEGER NOT NULL, prep_minutes INTEGER,
  rating REAL, FOREIGN KEY(restaurant_id) REFERENCES restaurants(id)
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS cart_items (
  id TEXT PRIMARY KEY, cart_id TEXT NOT NULL, dish_id TEXT NOT NULL,
  quantity INTEGER NOT NULL, FOREIGN KEY(cart_id) REFERENCES carts(id) ON DELETE CASCADE,
  FOREIGN KEY(dish_id) REFERENCES dishes(id), UNIQUE(cart_id,dish_id)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, hash TEXT NOT NULL,
  cart_snapshot TEXT NOT NULL, total INTEGER NOT NULL, expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, budget_limit INTEGER, budget_enforced INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL,
  estimated_delivery TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  cancelled_at TEXT, FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, dish_id TEXT NOT NULL,
  quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL,
  FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY(dish_id) REFERENCES dishes(id)
);
CREATE TABLE IF NOT EXISTS order_status_history (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, status TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS conversation_sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT,
  messages TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

const profileColumns = db.prepare("PRAGMA table_info(profiles)").all() as {name:string}[];
if (!profileColumns.some(column => column.name === "budget_configured")) {
  db.exec("ALTER TABLE profiles ADD COLUMN budget_configured INTEGER NOT NULL DEFAULT 0");
}
if (!profileColumns.some(column => column.name === "updated_at")) {
  db.exec("ALTER TABLE profiles ADD COLUMN updated_at TEXT");
  db.exec("UPDATE profiles SET updated_at=CURRENT_TIMESTAMP WHERE updated_at IS NULL");
}
const userColumns = db.prepare("PRAGMA table_info(users)").all() as {name:string}[];
if (!userColumns.some(column => column.name === "updated_at")) {
  db.exec("ALTER TABLE users ADD COLUMN updated_at TEXT");
  db.exec("UPDATE users SET updated_at=CURRENT_TIMESTAMP WHERE updated_at IS NULL");
}
const confirmationColumns=db.prepare("PRAGMA table_info(confirmations)").all() as {name:string}[];
if(!confirmationColumns.some(column=>column.name==="budget_limit"))db.exec("ALTER TABLE confirmations ADD COLUMN budget_limit INTEGER");
if(!confirmationColumns.some(column=>column.name==="budget_enforced"))db.exec("ALTER TABLE confirmations ADD COLUMN budget_enforced INTEGER NOT NULL DEFAULT 0");
db.exec("UPDATE confirmations SET used=1 WHERE budget_enforced=0 AND used=0");
db.exec("UPDATE profiles SET budget=NULL WHERE budget=500 AND budget_configured=0");
