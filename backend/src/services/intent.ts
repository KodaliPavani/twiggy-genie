import { z } from "zod";
import { FunctionCallingMode, GoogleGenerativeAI, SchemaType } from "@google/generative-ai";

export type ResultType = "restaurants" | "dishes";
export type IntentName =
  | "SEARCH_RESTAURANTS" | "SEARCH_DISHES" | "SEARCH_BY_CUISINE" | "SEARCH_BY_DIET"
  | "SEARCH_BY_INGREDIENT" | "SEARCH_BY_DISH_NAME" | "SEARCH_BY_PRICE" | "SEARCH_BY_RATING"
  | "SEARCH_BY_SPICE" | "SEARCH_BY_ETA" | "SEARCH_BY_ALLERGEN" | "EXCLUDE_DISH"
  | "ADD_TO_CART" | "UPDATE_QUANTITY" | "REMOVE_FROM_CART" | "VIEW_CART" | "PREVIEW_ORDER"
  | "CONFIRM_ORDER" | "TRACK_ORDER" | "CANCEL_ORDER" | "SHOW_MORE" | "SHOW_PREVIOUS" | "SHOW_MENU"
  | "UPDATE_PROFILE_BUDGET" | "GENERAL_FOOD_QUESTION";

export type SearchFilters = {
  cuisine?: string;
  query?: string;
  diet?: "veg" | "nonveg" | "eggetarian" | "jain";
  ingredients: string[];
  dishTerms: string[];
  excludedTerms: string[];
  excludedCategories: string[];
  excludedCuisines: string[];
  allergens: string[];
  maxPrice?: number;
  minRating?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  maxEta?: number;
  mainCourse?: boolean;
  openOnly?: boolean;
  nearMe?: boolean;
  clearFilters: string[];
};

export type ExtractedIntent = {
  intent: IntentName;
  resultType?: ResultType;
  isFollowUp: boolean;
  filters: SearchFilters;
  explicitBudget?: number;
  profileBudgetUpdate?:number;
};

const intentSchema = z.object({
  intent: z.enum([
    "SEARCH_RESTAURANTS","SEARCH_DISHES","SEARCH_BY_CUISINE","SEARCH_BY_DIET",
    "SEARCH_BY_INGREDIENT","SEARCH_BY_DISH_NAME","SEARCH_BY_PRICE","SEARCH_BY_RATING",
    "SEARCH_BY_SPICE","SEARCH_BY_ETA","SEARCH_BY_ALLERGEN","EXCLUDE_DISH",
    "ADD_TO_CART","UPDATE_QUANTITY","REMOVE_FROM_CART","VIEW_CART","PREVIEW_ORDER",
    "CONFIRM_ORDER","TRACK_ORDER","CANCEL_ORDER","SHOW_MORE","SHOW_PREVIOUS","SHOW_MENU","UPDATE_PROFILE_BUDGET","GENERAL_FOOD_QUESTION"
  ]),
  resultType:z.enum(["restaurants","dishes"]).optional(),
  isFollowUp:z.boolean(),
  explicitBudget:z.number().positive().optional(),
  profileBudgetUpdate:z.number().positive().optional(),
  filters:z.object({
    cuisine:z.string().optional(),diet:z.enum(["veg","nonveg","eggetarian","jain"]).optional(),
    query:z.string().optional(),
    ingredients:z.array(z.string()).default([]),dishTerms:z.array(z.string()).default([]),excludedTerms:z.array(z.string()).default([]),
    excludedCategories:z.array(z.string()).default([]),excludedCuisines:z.array(z.string()).default([]),allergens:z.array(z.string()).default([]),
    maxPrice:z.number().positive().optional(),minRating:z.number().min(0).max(5).optional(),
    minSpiceLevel:z.number().int().min(1).max(5).optional(),maxSpiceLevel:z.number().int().min(0).max(5).optional(),
    maxEta:z.number().positive().optional(),clearFilters:z.array(z.string()).default([]),
    mainCourse:z.boolean().optional(),openOnly:z.boolean().optional(),nearMe:z.boolean().optional()
  })
});

const ingredientAliases: Record<string,string[]> = {
  chicken:["chicken","chikken","chiken","chickn"], paneer:["paneer"], prawn:["prawn","prawns","shrimp"], fish:["fish"],
  egg:["egg","eggs"], mutton:["mutton","lamb"], beef:["beef"], pork:["pork"], tofu:["tofu"],
  mushroom:["mushroom","mushrooms"], potato:["potato","potatoes"], rice:["rice"], noodles:["noodle","noodles"]
};
const allergenAliases: Record<string,string[]> = {
  peanut:["peanut","peanuts"], tree_nut:["tree nut","tree nuts","almond","cashew","walnut"], dairy:["dairy","milk"],
  gluten:["gluten","wheat"], soy:["soy","soya"], shellfish:["shellfish","prawn","shrimp"], egg:["egg","eggs"]
};

function hasPhrase(text:string, values:string[]) {
  return values.some(value=>new RegExp(`(^|[^a-z])${value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}([^a-z]|$)`,"i").test(text));
}

function numberAfter(text:string, expression:RegExp) {
  const found=text.match(expression);
  const value=found?.[1] ?? found?.[2];
  return value ? Number(value.replace(/,/g,"")) : undefined;
}

export function extractIntent(input:string, knownCuisines:string[] = [], previousType?:ResultType):ExtractedIntent {
  const text=input.trim().toLowerCase().replace(/-/g," ");
  const filters:SearchFilters={ingredients:[],dishTerms:[],excludedTerms:[],excludedCategories:[],excludedCuisines:[],allergens:[],clearFilters:[]};
  const profileBudgetUpdate=numberAfter(text,/\b(?:set|change|update|increase|raise)\s+(?:my\s+)?(?:profile|default)\s+budget\s+to\s*(?:₹|rs\.?\s*)?([\d,]+)/i);
  const orderBudgetUpdate=numberAfter(text,/\b(?:actually\s+)?(?:increase|raise|set|change|update)\s+(?:my\s+)?(?:(?:active|order)\s+)?budget\s+(?:to|up to)\s*(?:₹|rs\.?\s*)?([\d,]+)/i);
  const explicitBudget=profileBudgetUpdate===undefined
    ?orderBudgetUpdate??numberAfter(text,/(?:under|below|less than|up to|within)\s*(?:₹|rs\.?\s*)?([\d,]+)\b(?!\s*(?:mins?|minutes?|hours?|hrs?|km)\b)|₹\s*([\d,]+)/i)
    :undefined;
  const requestedCuisine=knownCuisines.find(cuisine=>text.includes(cuisine.toLowerCase()));
  const cuisineExclusion=/\b(?:exclude|excluding|except|other than|don't show|do not show|without|no)\b/.test(text);
  if(requestedCuisine&&!cuisineExclusion)filters.cuisine=requestedCuisine;

  if(profileBudgetUpdate!==undefined)return intentSchema.parse({intent:"UPDATE_PROFILE_BUDGET",isFollowUp:true,profileBudgetUpdate,filters});
  if(/^(yes|confirm|go ahead)(?:\b|[,!])/.test(text)) return intentSchema.parse({intent:"CONFIRM_ORDER",isFollowUp:true,explicitBudget,filters});
  if(/\b(cancel|cancel my order)\b/.test(text)) return intentSchema.parse({intent:"CANCEL_ORDER",isFollowUp:true,explicitBudget,filters});
  if(/\b(track|where is|status of)\b/.test(text)) return intentSchema.parse({intent:"TRACK_ORDER",isFollowUp:true,explicitBudget,filters});
  if(/\b(show|view|what is in)\s+(my\s+)?cart\b|\bwhat(?:'s| is) my total\b|\btotal for (?:my )?cart\b/.test(text)) return intentSchema.parse({intent:"VIEW_CART",isFollowUp:true,explicitBudget,filters});
  if(/\b(?:place|preview)\s+(?:my\s+)?order\b|\bproceed\s+to\s+checkout\b|\bpreview\s+(?:my\s+)?cart\b|\bcheck\s*out(?:\s+(?:my\s+)?(?:order|cart))?\b/.test(text)) return intentSchema.parse({intent:"PREVIEW_ORDER",isFollowUp:true,explicitBudget,filters});
  if(/^show more\b|^more options\b/.test(text)) return intentSchema.parse({intent:"SHOW_MORE",isFollowUp:true,explicitBudget,filters});
  if(/^show (?:me )?(?:the )?previous\b|^previous page\b|^go back\b/.test(text)) return intentSchema.parse({intent:"SHOW_PREVIOUS",isFollowUp:true,explicitBudget,filters});
  if(/\bshow\b.*\bmenu\b/.test(text)) return intentSchema.parse({intent:"SHOW_MENU",isFollowUp:true,explicitBudget,filters});
  if(/\b(remove|delete)\b.*\b(cart|item)\b|^remove (?:that|it)$/.test(text)) return intentSchema.parse({intent:"REMOVE_FROM_CART",isFollowUp:true,explicitBudget,filters});
  if(/^make it (?:two|\d+)$|^change (?:it|quantity)\b/.test(text)) return intentSchema.parse({intent:"UPDATE_QUANTITY",isFollowUp:true,explicitBudget,filters});
  if(/\b(?:add|put|select|choose)\b.*\b(cart|option|it|dish|food|one|that|first|second|third|fourth|fifth|last)\b/.test(text)||
     /\b(?:order|i want)\b\s+(?:to\s+(?:add|order)\s+)?(?:the\s+)?(?:it|that|this|(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last)(?:\s+(?:option|one|item|dish))?|option\s+\d+)\b/.test(text)) {
    return intentSchema.parse({intent:"ADD_TO_CART",isFollowUp:true,explicitBudget,filters});
  }

  if(/^(?:clear|reset)\s+(?:all\s+)?filters?\b/.test(text))filters.clearFilters=["all"];
  else {
    const clearMatch=text.match(/\b(?:clear|remove)\s+(?:the\s+)?(price|budget|diet|cuisine|spice|rating|eta|allergen|ingredient|exclusion)\s+filter\b/);
    if(clearMatch)filters.clearFilters=[clearMatch[1]==="budget"?"price":clearMatch[1]];
  }
  const dietMatch=text.match(/\b(non\s*veg(?:etarian)?|nonveg(?:etarian)?|veg(?:etarian)?|jain|eggetarian)\b/i);
  if(dietMatch) {
    const diet=dietMatch[1].replace(/\s/g,"").toLowerCase();
    filters.diet=diet==="jain"?"jain":diet==="eggetarian"?"eggetarian":diet.startsWith("non")?"nonveg":"veg";
  }
  for(const [ingredient,aliases] of Object.entries(ingredientAliases)) {
    if(hasPhrase(text,aliases)) filters.ingredients.push(ingredient);
  }
  for(const [allergen,aliases] of Object.entries(allergenAliases)) {
    if(hasPhrase(text,aliases)&&(/\b(without|no|allergic to|allergy to|free from|free of)\b/i.test(text))) filters.allergens.push(allergen);
  }
  const removesSpicy=/\b(?:remove|exclude|excluding|without|no|don't show|do not show)\s+(?:the\s+)?spicy\b.*\b(?:dishes|ones|options|food)\b/i.test(text);
  const exclusion=text.match(/\b(?:exclude|excluding|except|other than|without|don't show|do not show|no)\s+(?:the\s+)?([a-z][a-z ]*?)(?:\s+(?:food|dishes?|options?|restaurants?|items?|please|under|below|with|only)\b|[,!.?]|$)/i);
  if(exclusion&&filters.allergens.length===0&&!/\bno restaurants that are closed\b/.test(text)) {
    const excluded=exclusion[1].trim();
    const cuisine=knownCuisines.find(value=>value.toLowerCase()===excluded.toLowerCase());
    if(cuisine)filters.excludedCuisines.push(cuisine);
    else if(/\b(sweets?|desserts?)\b/i.test(excluded))filters.excludedCategories.push("sweets");
    else if(!removesSpicy)filters.excludedTerms=excluded.split(/\s+/).filter(Boolean);
  }
  if(removesSpicy)filters.maxSpiceLevel=3;

  const dishTerms=["biryani","curry","fried rice","noodles","manchurian","tikka","dosa","idli","vada","thali","pizza","pasta","burger","pav bhaji","pani puri","rice","paneer","chapati","chapathi","roti"];
  filters.dishTerms=dishTerms.filter(term=>hasPhrase(text,[term])&&!(exclusion&&filters.allergens.length===0&&exclusion[1].toLowerCase().includes(term)));
  filters.maxPrice=explicitBudget;
  if(/\b(best|top|highly rated|highest rated|popular)\b/.test(text)) filters.minRating=4;
  const rating=numberAfter(text,/(?:rating|rated)\s*(?:above|over|at least|>=?)\s*([0-5](?:\.\d+)?)/i);
  if(rating!==undefined)filters.minRating=rating;
  if(filters.maxSpiceLevel===undefined&&/\b(spicy|spicier|hot dishes|high spice|extra spicy)\b/.test(text))filters.minSpiceLevel=4;
  if(/\bopen now|currently open|open restaurants\b|\bwhich are open\b|\bnot closed\b|\bno restaurants that are closed\b/.test(text))filters.openOnly=true;
  if(/\bnear me|nearby|closest\b/.test(text))filters.nearMe=true;
  filters.maxEta=numberAfter(text,/(?:under|within|in)\s+(\d+)\s*(?:minutes?|mins?)/i);
  if(/\bmain course\b/.test(text))filters.mainCourse=true;
  if(filters.ingredients.length||filters.dishTerms.length||filters.cuisine)filters.query=input.trim();

  const constraintUpdate=Boolean(filters.diet||filters.allergens.length||filters.maxPrice!==undefined||
    filters.minSpiceLevel!==undefined||filters.maxSpiceLevel!==undefined||filters.maxEta!==undefined||
    filters.excludedTerms.length||filters.excludedCategories.length||filters.excludedCuisines.length||
    filters.clearFilters.length||orderBudgetUpdate!==undefined);
  const refinement=/^(actually\s+)?(only|other than|except|exclude|excluding|without|under|below|less than|increase|raise|set|change|update|make it|show something|show me something|show their|show more|more options|show previous|previous page|which|what about|don't show|do not show|no|remove|clear|reset)\b/.test(text);
  const newSearch=/^(show me|find|search|recommend|suggest|i want)\b/.test(text)&&!/^show me something\b/.test(text);
  const followUp=refinement||constraintUpdate&&Boolean(previousType)&&!newSearch;
  const restaurantMention=/\brestaurants?\b|\bplaces to eat\b|\bwhere to eat\b/.test(text);
  const entityPronoun=/\b(their|those restaurants|these restaurants)\b/.test(text);
  const cuisineSearch=Boolean(filters.cuisine);
  let resultType:ResultType|undefined;
  if(restaurantMention||(/\bbest|highly rated|top\b/.test(text)&&previousType!=="dishes"&&!filters.ingredients.length&&!filters.dishTerms.length)) resultType="restaurants";
  else if(entityPronoun&&previousType==="restaurants") resultType="dishes";
  else if(followUp&&previousType) resultType=previousType;
  else if(previousType==="restaurants"&&cuisineSearch&&/^(only|just)\b/.test(text)) resultType="restaurants";
  else resultType="dishes";

  let intent:IntentName;
  if(resultType==="restaurants") intent=filters.cuisine?"SEARCH_BY_CUISINE":rating!==undefined?"SEARCH_BY_RATING":"SEARCH_RESTAURANTS";
  else if(filters.excludedTerms.length||filters.excludedCategories.length||filters.excludedCuisines.length) intent="EXCLUDE_DISH";
  else if(filters.allergens.length) intent="SEARCH_BY_ALLERGEN";
  else if(filters.minSpiceLevel||filters.maxSpiceLevel!==undefined) intent="SEARCH_BY_SPICE";
  else if(filters.maxEta) intent="SEARCH_BY_ETA";
  else if(filters.maxPrice!==undefined) intent="SEARCH_BY_PRICE";
  else if(filters.diet) intent="SEARCH_BY_DIET";
  else if(filters.cuisine) intent="SEARCH_BY_CUISINE";
  else if(filters.dishTerms.length) intent="SEARCH_BY_DISH_NAME";
  else if(filters.ingredients.length) intent="SEARCH_BY_INGREDIENT";
  else if(/\b(show|find|explore|recommend|suggest|search|compare|food|dish|meal|main course|do you have|anything|want to eat)\b/.test(text)) intent="SEARCH_DISHES";
  else intent="GENERAL_FOOD_QUESTION";
  if(filters.clearFilters.length&&intent==="GENERAL_FOOD_QUESTION")intent=previousType==="restaurants"?"SEARCH_RESTAURANTS":"SEARCH_DISHES";
  return intentSchema.parse({intent,resultType,isFollowUp:followUp,explicitBudget,filters});
}

export async function extractIntentWithModel(input:string,knownCuisines:string[]=[],previousType?:ResultType,conversationSummary?:string):Promise<ExtractedIntent> {
  const deterministic=extractIntent(input,knownCuisines,previousType);
  const apiKey=process.env.GEMINI_API_KEY;
  const filters=deterministic.filters;
  const hasExtractedConstraint=Boolean(filters.cuisine||filters.query||filters.diet||filters.ingredients.length||
    filters.dishTerms.length||filters.excludedTerms.length||filters.excludedCategories.length||filters.excludedCuisines.length||
    filters.allergens.length||filters.maxPrice!==undefined||filters.minRating!==undefined||filters.minSpiceLevel!==undefined||
    filters.maxSpiceLevel!==undefined||filters.maxEta!==undefined||filters.mainCourse);
  const canEnrich=deterministic.intent==="GENERAL_FOOD_QUESTION"||
    ((deterministic.intent.startsWith("SEARCH_")||deterministic.intent==="EXCLUDE_DISH")&&!hasExtractedConstraint);
  if(!apiKey||!canEnrich)return deterministic;
  const intentValues=["SEARCH_RESTAURANTS","SEARCH_DISHES","SEARCH_BY_CUISINE","SEARCH_BY_DIET","SEARCH_BY_INGREDIENT","SEARCH_BY_DISH_NAME","SEARCH_BY_PRICE","SEARCH_BY_RATING","SEARCH_BY_SPICE","SEARCH_BY_ETA","SEARCH_BY_ALLERGEN","EXCLUDE_DISH","ADD_TO_CART","UPDATE_QUANTITY","REMOVE_FROM_CART","VIEW_CART","PREVIEW_ORDER","CONFIRM_ORDER","TRACK_ORDER","CANCEL_ORDER","SHOW_MORE","SHOW_PREVIOUS","SHOW_MENU","UPDATE_PROFILE_BUDGET","GENERAL_FOOD_QUESTION"];
  try {
    const model=new GoogleGenerativeAI(apiKey).getGenerativeModel({model:process.env.GEMINI_MODEL||"gemini-2.0-flash"});
    const response=await model.generateContent({
      contents:[{role:"user",parts:[{text:`Classify this food-ordering message into the provided structured intent function. Do not invent food, prices, or restaurant data. Return only the function call.\n\nConversation context: ${conversationSummary||"none"}\nMessage: ${input}`}]}],
      tools:[{functionDeclarations:[{
        name:"extract_search_intent",
        description:"Return a validated search or commerce intent with explicit user constraints.",
        parameters:{
          type:SchemaType.OBJECT,
          properties:{
            intent:{type:SchemaType.STRING,format:"enum",enum:intentValues},
            resultType:{type:SchemaType.STRING,format:"enum",enum:["restaurants","dishes"]},
            isFollowUp:{type:SchemaType.BOOLEAN},
            filters:{type:SchemaType.OBJECT,properties:{
              cuisine:{type:SchemaType.STRING},diet:{type:SchemaType.STRING,format:"enum",enum:["veg","nonveg","eggetarian","jain"]},
              ingredients:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              dishTerms:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              excludedTerms:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              excludedCategories:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              excludedCuisines:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              allergens:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              maxPrice:{type:SchemaType.NUMBER},minRating:{type:SchemaType.NUMBER},
              minSpiceLevel:{type:SchemaType.NUMBER},maxSpiceLevel:{type:SchemaType.NUMBER},maxEta:{type:SchemaType.NUMBER},
              clearFilters:{type:SchemaType.ARRAY,items:{type:SchemaType.STRING}},
              mainCourse:{type:SchemaType.BOOLEAN},openOnly:{type:SchemaType.BOOLEAN},nearMe:{type:SchemaType.BOOLEAN}
            },required:["ingredients","dishTerms","excludedTerms","excludedCategories","excludedCuisines","allergens","clearFilters"]}
          },
          required:["intent","isFollowUp","filters"]
        }
      }]}],
      toolConfig:{functionCallingConfig:{mode:FunctionCallingMode.ANY,allowedFunctionNames:["extract_search_intent"]}}
    });
    const call=response.response.functionCalls()?.find(item=>item.name==="extract_search_intent");
    if(!call)return deterministic;
    const parsed=intentSchema.safeParse(call.args);
    if(!parsed.success){
      console.warn("Gemini returned an invalid intent; deterministic parsing was used.");
      return deterministic;
    }
    const allowedIngredients=new Set(Object.keys(ingredientAliases));
    const allowedAllergens=new Set(Object.keys(allergenAliases));
    const allowedCategories=new Set(["sweets"]);
    const incoming=parsed.data;
    if(!["SEARCH_RESTAURANTS","SEARCH_DISHES","SEARCH_BY_CUISINE","SEARCH_BY_DIET","SEARCH_BY_INGREDIENT","SEARCH_BY_DISH_NAME","SEARCH_BY_PRICE","SEARCH_BY_RATING","SEARCH_BY_SPICE","SEARCH_BY_ETA","SEARCH_BY_ALLERGEN","EXCLUDE_DISH","GENERAL_FOOD_QUESTION"].includes(incoming.intent))return deterministic;
    const cuisine=knownCuisines.find(value=>value.toLowerCase()===incoming.filters.cuisine?.toLowerCase());
    const filters:SearchFilters={
      ...deterministic.filters,
      cuisine:deterministic.filters.cuisine||cuisine,
      diet:deterministic.filters.diet||incoming.filters.diet,
      ingredients:deterministic.filters.ingredients.length?deterministic.filters.ingredients:incoming.filters.ingredients.filter(value=>allowedIngredients.has(value.toLowerCase())),
      dishTerms:deterministic.filters.dishTerms.length?deterministic.filters.dishTerms:incoming.filters.dishTerms,
      excludedTerms:[...new Set([...deterministic.filters.excludedTerms,...incoming.filters.excludedTerms])],
      excludedCategories:[...new Set([...deterministic.filters.excludedCategories,...incoming.filters.excludedCategories.filter(value=>allowedCategories.has(value.toLowerCase()))])],
      excludedCuisines:[...new Set([...deterministic.filters.excludedCuisines,...incoming.filters.excludedCuisines.filter(value=>knownCuisines.some(cuisine=>cuisine.toLowerCase()===value.toLowerCase()))])],
      allergens:[...new Set([...deterministic.filters.allergens,...incoming.filters.allergens.filter(value=>allowedAllergens.has(value.toLowerCase()))])],
      maxPrice:deterministic.explicitBudget,
      minRating:deterministic.filters.minRating??incoming.filters.minRating,
      minSpiceLevel:deterministic.filters.minSpiceLevel??incoming.filters.minSpiceLevel,
      maxSpiceLevel:deterministic.filters.maxSpiceLevel??incoming.filters.maxSpiceLevel,
      maxEta:deterministic.filters.maxEta??incoming.filters.maxEta,
      mainCourse:deterministic.filters.mainCourse??incoming.filters.mainCourse,
      openOnly:deterministic.filters.openOnly??incoming.filters.openOnly,
      nearMe:deterministic.filters.nearMe??incoming.filters.nearMe,
      clearFilters:deterministic.filters.clearFilters
    };
    return intentSchema.parse({
      intent:incoming.intent,
      resultType:incoming.resultType||deterministic.resultType||previousType||"dishes",
      isFollowUp:deterministic.isFollowUp,
      explicitBudget:deterministic.explicitBudget,
      filters
    });
  } catch {
    console.warn("Gemini intent extraction failed; deterministic parsing was used.");
    return deterministic;
  }
}
