import "dotenv/config";
import { createApp } from "./app.js";
import { db } from "./data/db.js";
import * as commerce from "./services/commerce.js";

const port=Number(process.env.PORT||4000);
createApp().listen(port,"0.0.0.0",()=>console.log(`Twiggy API listening on 0.0.0.0:${port}`));
setInterval(()=>{
  const active=db.prepare("SELECT id,user_id,status FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')").all() as any[];
  for(const order of active){
    try{commerce.advanceOrder(order.user_id,order.id);}catch(error){console.error(`Failed to advance order ${order.id}:`,error);}
  }
},15000);
