import "dotenv/config";
import { createApp } from "../../backend/src/app.js";
const port=Number(process.env.MCP_PORT||4001);
createApp().listen(port,()=>console.log(`Twiggy MCP and API listening on http://localhost:${port}/mcp`));
