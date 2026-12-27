import { db } from "../data/db.js";
import { v4 as uuid } from "uuid";
import { profileFor } from "./commerce.js";
import type { IntentName, ResultType, SearchFilters } from "./intent.js";

export type ConversationTurn = { role:"user"|"assistant"; content:string; intent?:IntentName };
export type DisplayedResult = { id:string; name:string; restaurantId?:string };
export type ConversationContext = {
  conversationId:string;
  activeIntent?:IntentName;
  history:ConversationTurn[];
  budget?:number;
  excludedTerms:string[];
  diet?:string;
  cuisine?:string;
  options:string[];
  lastDisplayedResults:DisplayedResult[];
  selectedItems:string[];
  selectedDishId?:string;
  selectedRestaurantId?:string;
  pendingConfirmationId?:string;
  awaitingConfirmation:boolean;
  resultType?:ResultType;
  restaurantIds:string[];
  resultIds:string[];
  page:number;
  pageSize:number;
  totalResults:number;
  searchFilters?:SearchFilters;
};

function emptyContext(conversationId=uuid()):ConversationContext {
  return {
    conversationId,history:[],excludedTerms:[],options:[],lastDisplayedResults:[],selectedItems:[],
    restaurantIds:[],resultIds:[],page:0,pageSize:10,totalResults:0,awaitingConfirmation:false
  };
}

export function mergeSearchFilters(current:SearchFilters|undefined,incoming:SearchFilters,followUp:boolean):SearchFilters {
  const merged:SearchFilters=followUp&&current
    ? {...current,ingredients:[...current.ingredients],dishTerms:[...current.dishTerms],excludedTerms:[...current.excludedTerms],
      excludedCategories:[...current.excludedCategories],excludedCuisines:[...current.excludedCuisines],allergens:[...current.allergens],clearFilters:[]}
    : {ingredients:[],dishTerms:[],excludedTerms:[],excludedCategories:[],excludedCuisines:[],allergens:[],clearFilters:[]};
  for(const clear of incoming.clearFilters) {
    if(clear==="all") {
      Object.assign(merged,{ingredients:[],dishTerms:[],excludedTerms:[],excludedCategories:[],excludedCuisines:[],allergens:[],
        cuisine:undefined,query:undefined,diet:undefined,maxPrice:undefined,minRating:undefined,minSpiceLevel:undefined,
        maxSpiceLevel:undefined,maxEta:undefined,mainCourse:undefined,openOnly:undefined,nearMe:undefined});
      continue;
    }
    if(clear==="price")merged.maxPrice=undefined;
    if(clear==="diet")merged.diet=undefined;
    if(clear==="cuisine")merged.cuisine=undefined;
    if(clear==="spice"){merged.minSpiceLevel=undefined;merged.maxSpiceLevel=undefined;}
    if(clear==="rating")merged.minRating=undefined;
    if(clear==="eta")merged.maxEta=undefined;
    if(clear==="allergen")merged.allergens=[];
    if(clear==="ingredient")merged.ingredients=[];
    if(clear==="exclusion"){merged.excludedTerms=[];merged.excludedCategories=[];merged.excludedCuisines=[];}
  }
  if(incoming.cuisine)merged.cuisine=incoming.cuisine;
  if(incoming.query)merged.query=incoming.query;
  if(incoming.diet)merged.diet=incoming.diet;
  for(const key of ["ingredients","dishTerms","excludedTerms","excludedCategories","excludedCuisines","allergens"] as const) {
    if(incoming[key].length)merged[key]=[...new Set([...merged[key],...incoming[key]])];
  }
  if(incoming.maxPrice!==undefined)merged.maxPrice=incoming.maxPrice;
  if(incoming.minRating!==undefined)merged.minRating=incoming.minRating;
  if(incoming.minSpiceLevel!==undefined){merged.minSpiceLevel=incoming.minSpiceLevel;merged.maxSpiceLevel=undefined;}
  if(incoming.maxSpiceLevel!==undefined){merged.maxSpiceLevel=incoming.maxSpiceLevel;merged.minSpiceLevel=undefined;}
  if(incoming.maxEta!==undefined)merged.maxEta=incoming.maxEta;
  if(incoming.mainCourse!==undefined)merged.mainCourse=incoming.mainCourse;
  if(incoming.openOnly!==undefined)merged.openOnly=incoming.openOnly;
  if(incoming.nearMe!==undefined)merged.nearMe=incoming.nearMe;
  merged.clearFilters=[];
  return merged;
}

export function resetSearchContext(context:ConversationContext,budget?:number) {
  if(budget!==undefined)context.budget=budget;
  context.resultType=undefined;context.searchFilters=undefined;context.restaurantIds=[];
  context.resultIds=[];context.options=[];context.lastDisplayedResults=[];context.selectedItems=[];
  context.selectedDishId=undefined;context.selectedRestaurantId=undefined;context.page=0;context.totalResults=0;
  context.pendingConfirmationId=undefined;context.awaitingConfirmation=false;
}

export function recordDisplayedResults(context:ConversationContext,results:Array<Record<string,unknown>>,page:number,pageSize:number) {
  const start=page*pageSize;
  const visible=results.slice(start,start+pageSize);
  context.page=page;context.pageSize=pageSize;context.totalResults=results.length;
  context.resultIds=results.map(row=>String(row.id));
  context.options=visible.map(row=>String(row.id));
  context.lastDisplayedResults=visible.map(row=>({
    id:String(row.id),name:String(row.name),
    restaurantId:row.restaurant_id?String(row.restaurant_id):undefined
  }));
  return visible;
}

function parseContext(messages:string,conversationId:string):ConversationContext {
  try {
    const stored=JSON.parse(messages);
    if(!stored||typeof stored!=="object"||Array.isArray(stored))return emptyContext(conversationId);
    const rawFilters=stored.searchFilters&&typeof stored.searchFilters==="object"?stored.searchFilters:undefined;
    const searchFilters=rawFilters?{
      ...rawFilters,
      ingredients:Array.isArray(rawFilters.ingredients)?rawFilters.ingredients:[],
      dishTerms:Array.isArray(rawFilters.dishTerms)?rawFilters.dishTerms:[],
      excludedTerms:Array.isArray(rawFilters.excludedTerms)?rawFilters.excludedTerms:[],
      excludedCategories:Array.isArray(rawFilters.excludedCategories)?rawFilters.excludedCategories:[],
      excludedCuisines:Array.isArray(rawFilters.excludedCuisines)?rawFilters.excludedCuisines:[],
      allergens:Array.isArray(rawFilters.allergens)?rawFilters.allergens:[],
      clearFilters:Array.isArray(rawFilters.clearFilters)?rawFilters.clearFilters:[]
    } as SearchFilters:undefined;
    return {
      ...emptyContext(conversationId),...stored,conversationId,
      searchFilters,
      history:Array.isArray(stored.history)?stored.history:[],
      excludedTerms:Array.isArray(stored.excludedTerms)?stored.excludedTerms:[],
      options:Array.isArray(stored.options)?stored.options:[],
      lastDisplayedResults:Array.isArray(stored.lastDisplayedResults)?stored.lastDisplayedResults:
        Array.isArray(stored.options)?stored.options.map((id:string)=>({id,name:""})):[],
      selectedItems:Array.isArray(stored.selectedItems)?stored.selectedItems:[],
      restaurantIds:Array.isArray(stored.restaurantIds)?stored.restaurantIds:[],
      resultIds:Array.isArray(stored.resultIds)?stored.resultIds:[],
      page:Number.isInteger(stored.page)?stored.page:0,
      pageSize:Number.isInteger(stored.pageSize)?stored.pageSize:10,
      totalResults:Number.isInteger(stored.totalResults)?stored.totalResults:
        Array.isArray(stored.resultIds)?stored.resultIds.length:0,
      awaitingConfirmation:Boolean(stored.awaitingConfirmation)
    };
  } catch {
    return emptyContext(conversationId);
  }
}

export function getConversationContext(userId:string,conversationId?:string):ConversationContext {
  const row=conversationId
    ? db.prepare("SELECT id,messages FROM conversation_sessions WHERE user_id=? AND id=?").get(userId,conversationId) as {id:string;messages:string}|undefined
    : db.prepare("SELECT id,messages FROM conversation_sessions WHERE user_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1").get(userId) as {id:string;messages:string}|undefined;
  if(row)return parseContext(row.messages,row.id);
  const context=emptyContext();
  saveConversationContext(userId,context);
  return context;
}

export function saveConversationContext(userId:string,context:ConversationContext):ConversationContext {
  let id=context.conversationId||uuid();
  const owned=db.prepare("SELECT id FROM conversation_sessions WHERE user_id=? AND id=?").get(userId,id) as {id:string}|undefined;
  if(!owned&&db.prepare("SELECT id FROM conversation_sessions WHERE id=?").get(id))id=uuid();
  context.conversationId=id;
  const serialized=JSON.stringify(context);
  if(owned)db.prepare("UPDATE conversation_sessions SET messages=?,updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=? AND user_id=?").run(serialized,id,userId);
  else db.prepare("INSERT INTO conversation_sessions(id,user_id,title,messages,updated_at) VALUES(?,?,?,?,strftime('%Y-%m-%d %H:%M:%f','now'))").run(id,userId,"Food planning",serialized);
  return context;
}

export function resetConversation(userId:string,conversationId?:string):ConversationContext {
  const existing=conversationId?getConversationContext(userId,conversationId):undefined;
  return saveConversationContext(userId,emptyContext(existing?.conversationId));
}

export function setConversationBudget(userId:string,budget:number,conversationId?:string) {
  const context=getConversationContext(userId,conversationId);
  context.budget=budget;
  saveConversationContext(userId,context);
  return context;
}

export type BudgetSummary = {
  profile_default_budget: number | null;
  request_budget: number | null;
  active_budget: number | null;
  source: "request" | "profile" | "none";
};

export function budgetSummaryFor(userId:string,context?:ConversationContext):BudgetSummary {
  const activeContext=context??getConversationContext(userId);
  const profile=profileFor(userId);
  const profileDefault=profile?.budget==null?null:Number(profile.budget);
  const requestBudget=activeContext.budget==null?null:Number(activeContext.budget);
  if(requestBudget!=null){
    return {profile_default_budget:profileDefault,request_budget:requestBudget,active_budget:requestBudget,source:"request"};
  }
  if(profileDefault!=null){
    return {profile_default_budget:profileDefault,request_budget:null,active_budget:profileDefault,source:"profile"};
  }
  return {profile_default_budget:null,request_budget:null,active_budget:null,source:"none"};
}

export function activeBudgetFor(userId:string,explicitBudget?:number,context?:ConversationContext) {
  if(explicitBudget!=null)return explicitBudget;
  const activeContext=context??getConversationContext(userId);
  if(activeContext.budget!=null)return activeContext.budget;
  const profile=profileFor(userId);
  return profile?.budget==null?undefined:Number(profile.budget);
}
