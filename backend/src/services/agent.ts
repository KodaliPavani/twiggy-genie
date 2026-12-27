import * as commerce from "./commerce.js";
import { activeBudgetFor, budgetSummaryFor, getConversationContext, mergeSearchFilters, recordDisplayedResults, resetConversation, resetSearchContext, saveConversationContext, type ConversationContext } from "./conversation.js";
import { extractIntentWithModel, type ExtractedIntent, type ResultType, type SearchFilters } from "./intent.js";

const pageSize=10;
const knownCuisines=[...new Set(commerce.searchRestaurants({}).map((row:any)=>String(row.cuisine)))];

function errorReply(error:any) {
  if(error?.code==="BUDGET_EXCEEDED")return error.message;
  if(error?.code==="CONSTRAINT_VIOLATION")return `I can't add that item: ${error.message}.`;
  if(error?.status===409)return error.message||"That restaurant is closed or this cart action is no longer available.";
  return error?.message||"I couldn't complete that action.";
}

async function getPlan(userId:string,message:string,context:ConversationContext):Promise<ExtractedIntent> {
  const summary=JSON.stringify({
    activeIntent:context.activeIntent,resultType:context.resultType,filters:context.searchFilters,
    page:context.page,totalResults:context.totalResults,recentIntents:context.history.slice(-8).map(turn=>turn.intent).filter(Boolean)
  });
  return extractIntentWithModel(message,knownCuisines,context.resultType,summary);
}

function searchResults(userId:string,resultType:ResultType,filters:SearchFilters,context:ConversationContext) {
  const profile=commerce.profileFor(userId);
  const maxPrice=filters.maxPrice??context.budget;
  if(resultType==="restaurants") {
    return commerce.searchRestaurantsForUser(userId,{
      city:profile?.city,cuisine:filters.cuisine,diet:filters.diet,ingredients:filters.ingredients,
      dishTerms:filters.dishTerms,excludedTerms:filters.excludedTerms,excludedCategories:filters.excludedCategories,
      excludedCuisines:filters.excludedCuisines,max_price:maxPrice,min_rating:filters.minRating,
      min_spice_level:filters.minSpiceLevel,max_spice_level:filters.maxSpiceLevel,max_eta:filters.maxEta,
      allergens:filters.allergens,openOnly:filters.openOnly,nearMe:filters.nearMe,conversationContext:context
    });
  }
  return commerce.searchDishes(userId,{
    city:profile?.city,cuisine:filters.cuisine,diet:filters.diet,ingredients:filters.ingredients,
    dishTerms:filters.dishTerms,excludedTerms:filters.excludedTerms,excludedCategories:filters.excludedCategories,
    excludedCuisines:filters.excludedCuisines,allergens:filters.allergens,query:filters.query,
    max_price:maxPrice,min_rating:filters.minRating,min_spice_level:filters.minSpiceLevel,max_spice_level:filters.maxSpiceLevel,
    max_eta:filters.maxEta,mainCourse:filters.mainCourse,conversationContext:context,
    restaurantIds:context.restaurantIds.length?context.restaurantIds:undefined
  });
}

function locationFailure(availability:ReturnType<typeof commerce.deliveryAvailabilityForUser>) {
  if(availability.status==="unsupported_city"){
    return `We're sorry! Twiggy Genie hasn't reached ${availability.city||"your city"} yet. We're working on expanding our delivery network. Please try an address in one of our supported cities.`;
  }
  if(availability.status==="no_restaurants_nearby")return "We couldn't find restaurants within your delivery area. Try another nearby address.";
  return "We couldn't determine your delivery location. Please update your city or delivery coordinates in your profile.";
}

function renderPage(userId:string,context:ConversationContext,page:number,header?:string) {
  if(!context.resultType||!context.searchFilters)return {reply:"What would you like to search for?",options:[]};
  const availability=commerce.deliveryAvailabilityForUser(userId);
  if(!availability.available){
    return {reply:locationFailure(availability),resultType:context.resultType,restaurants:[],options:[],totalResults:0,hasMore:false,location_availability:availability};
  }
  const results=searchResults(userId,context.resultType,context.searchFilters,context);
  const start=page*pageSize;
  const visible=recordDisplayedResults(context,results,page,pageSize);
  if(context.resultType==="restaurants") {
    context.restaurantIds=[...new Set([...context.restaurantIds,...context.options])];
    return {
      reply:header||`Showing restaurants ${start+1}-${start+visible.length} of ${results.length}.`,
      resultType:"restaurants" as const,restaurants:visible,totalResults:results.length,hasMore:start+visible.length<results.length,
      location_availability:availability,
      remainingResults:Math.max(0,results.length-start-visible.length),
      tool_activity:["Searching restaurants","Applying cuisine, availability, and profile constraints","Ranking by relevance and rating"]
    };
  }
  return {
    reply:header||`Showing dishes ${start+1}-${start+visible.length} of ${results.length}.`,
    resultType:"dishes" as const,options:visible,totalResults:results.length,hasMore:start+visible.length<results.length,
    location_availability:availability,
    remainingResults:Math.max(0,results.length-start-visible.length),
    tool_activity:["Searching dataset menus","Applying profile, dietary, and allergen constraints","Ranking matching dishes"]
  };
}

function noResultsReply(type:ResultType,filters:SearchFilters) {
  const kind=type==="restaurants"?"restaurants":"dishes";
  const reason=filters.allergens.length?" after excluding your allergens":filters.diet?" that match the requested diet":" matching those filters";
  return `I couldn't find any open ${kind}${reason}. Try a different cuisine, dish, or filter.`;
}

export function clearAgentConversation(userId:string,conversationId?:string) {
  return resetConversation(userId,conversationId);
}

export async function processMessage(userId:string,message:string,conversationId?:string,requestId?:string) {
  const context=getConversationContext(userId,conversationId);
  const text=message.trim();
  context.history.push({role:"user",content:text});
  const result=await processMessageWithContext(userId,text,context,requestId);
  context.history.push({role:"assistant",content:String(result.reply||""),intent:result.intent});
  if(context.history.length>24)context.history=context.history.slice(-24);
  saveConversationContext(userId,context);
  return {...result,conversation_id:context.conversationId,budget:budgetSummaryFor(userId,context)};
}

async function processMessageWithContext(userId:string,message:string,context:ConversationContext,requestId?:string) {
  const text=message.trim();
  const profile=commerce.profileFor(userId);
  const plan=await getPlan(userId,text,context);
  context.activeIntent=plan.intent;
  const userTurn=context.history[context.history.length-1];
  if(userTurn?.role==="user")userTurn.intent=plan.intent;
  if(plan.explicitBudget!==undefined)context.budget=plan.explicitBudget;

  if(plan.intent==="UPDATE_PROFILE_BUDGET"){
    commerce.updateProfileBudget(userId,Number(plan.profileBudgetUpdate));
    return {intent:plan.intent,reply:`Your saved profile budget is now ₹${plan.profileBudgetUpdate}. This changes your default budget, not an active order budget.`,tool_activity:["Updating saved profile budget"]};
  }
  if(plan.intent==="TRACK_ORDER") {
    const orders=commerce.listOrders(userId) as any[];
    const latest=orders.length?commerce.getOrder(userId,String(orders[0].id)):undefined;
    return {intent:plan.intent,reply:latest?`Your latest order (${latest.id}) is ${latest.status}.`:"You do not have an order to track.",order:latest,tool_activity:["Tracking order"]};
  }
  if(plan.intent==="CANCEL_ORDER") {
    const orders=commerce.listOrders(userId) as any[];
    if(!orders.length)return {intent:plan.intent,reply:"No order is available to cancel.",tool_activity:["Checking cancellable orders"]};
    try{return {intent:plan.intent,reply:"Order cancelled.",order:commerce.cancelOrder(userId,String(orders[0].id)),tool_activity:["Cancelling order"]};}
    catch(error:any){return {intent:plan.intent,reply:errorReply(error),tool_activity:["Cancellation rejected"]};}
  }
  if(plan.intent==="VIEW_CART") {
    const cart=commerce.viewCart(userId);
    const budget=budgetSummaryFor(userId,context);
    const budgetText=budget.active_budget!=null
      ? budget.source==="request"
        ? ` Active order limit: ₹${budget.active_budget.toLocaleString("en-IN")} (current request budget${budget.profile_default_budget!=null?`; profile default: ₹${budget.profile_default_budget.toLocaleString("en-IN")}`:""}).`
        : ` Active order limit: ₹${budget.active_budget.toLocaleString("en-IN")} (profile default budget).`
      : "";
    return {intent:plan.intent,reply:(cart.items.length?`Your current cart total is ₹${cart.total}. Here is the cart.`:"Your cart is empty. The total is ₹0.")+budgetText,cart,tool_activity:["Retrieving cart"]};
  }
  if(plan.intent==="PREVIEW_ORDER") {
    try{
      const preview=commerce.previewOrder(userId,activeBudgetFor(userId,context.budget,context));
      const budget=budgetSummaryFor(userId,context);
      const budgetLine=budget.active_budget!=null
        ? budget.source==="request"
          ? ` Active order limit: ₹${budget.active_budget.toLocaleString("en-IN")} (current request budget${budget.profile_default_budget!=null?`; profile default: ₹${budget.profile_default_budget.toLocaleString("en-IN")}`:""}).`
          : ` Active order limit: ₹${budget.active_budget.toLocaleString("en-IN")} (profile default budget).`
        : " The active budget applies to the final payable amount.";
      context.pendingConfirmationId=preview.confirmation_id;
      context.awaitingConfirmation=true;
      saveConversationContext(userId,context);
      return {intent:plan.intent,reply:`Review: food subtotal ₹${preview.subtotal} + delivery fee ₹${preview.delivery_fee} = final payable amount ₹${preview.total}.${budgetLine}${preview.requires_reconfirmation?" This order is above ₹2,000 and needs explicit reconfirmation.":""}`,preview,tool_activity:["Validating cart","Generating secure order preview"]};
    }catch(error:any){return {intent:plan.intent,reply:errorReply(error),tool_activity:["Order preview rejected"]};}
  }
  if(plan.intent==="CONFIRM_ORDER") {
    if(!context.pendingConfirmationId)return {intent:plan.intent,reply:"There is no pending order preview to confirm. Ask me to place your order first.",tool_activity:["No pending confirmation"]};
    try{
      const order=commerce.placeOrder(userId,context.pendingConfirmationId);
      context.pendingConfirmationId=undefined;context.selectedDishId=undefined;context.awaitingConfirmation=false;
      saveConversationContext(userId,context);
      return {intent:plan.intent,reply:`Order placed successfully. Order ID: ${order.id}. Status: ${order.status}.`,order,tool_activity:["Explicit confirmation received","Placing order"]};
    }catch(error:any){    context.pendingConfirmationId=undefined;context.awaitingConfirmation=false;saveConversationContext(userId,context);return {intent:plan.intent,reply:errorReply(error),tool_activity:["Order placement rejected"]};}
  }
  if(plan.intent==="UPDATE_QUANTITY") {
    const cart=commerce.viewCart(userId);
    const item=cart.items.find(row=>row.id===context.selectedDishId)|| (cart.items.length===1?cart.items[0]:undefined);
    if(!item)return {intent:plan.intent,reply:"Which cart item should I update?",tool_activity:["Clarification requested"]};
    const quantity=text.toLowerCase()==="make it two"?2:Number(text.match(/\d+/)?.[0]);
    try{
      const updated=commerce.updateCartItem(userId,String(item.cart_item_id),quantity,activeBudgetFor(userId,context.budget,context));
      context.selectedDishId=item.id;saveConversationContext(userId,context);
      return {intent:plan.intent,reply:`Updated ${item.name} to quantity ${quantity}.`,cart:updated,tool_activity:["Updating cart quantity"]};
    }catch(error:any){return {intent:plan.intent,reply:errorReply(error),tool_activity:["Cart update rejected"]};}
  }
  if(plan.intent==="REMOVE_FROM_CART") {
    const cart=commerce.viewCart(userId);
    const index=text.match(/\b(first|1st|second|2nd|third|3rd)\s+(?:item|dish)\b/i);
    const position=index?({first:0,"1st":0,second:1,"2nd":1,third:2,"3rd":2} as Record<string,number>)[index[1].toLowerCase()]:undefined;
    const target=position==null
      ? cart.items.find(row=>row.id===context.selectedDishId)||(cart.items.length===1?cart.items[0]:undefined)
      : cart.items[position];
    if(!target)return {intent:plan.intent,reply:"Which cart item should I remove? Please identify it by name or position.",tool_activity:["Clarification requested"]};
    const updated=commerce.removeCartItem(userId,String(target.cart_item_id));
    if(context.selectedDishId===target.id)context.selectedDishId=undefined;
    saveConversationContext(userId,context);
    return {intent:plan.intent,reply:`Removed ${target.name} from your cart.`,cart:updated,tool_activity:["Removing cart item"]};
  }
  if(plan.intent==="ADD_TO_CART") {
    const position=text.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last)\s+(?:option|one|item)\b/i);
    const index=position
      ? position[1].toLowerCase()==="last"?context.lastDisplayedResults.length-1:
        ({first:0,"1st":0,second:1,"2nd":1,third:2,"3rd":2,fourth:3,"4th":3,fifth:4,"5th":4} as Record<string,number>)[position[1].toLowerCase()]
      : undefined;
    const refersToItem=/\b(?:that|it)\b/i.test(text);
    const selectedReference=context.selectedDishId&&context.resultIds.includes(context.selectedDishId)?context.selectedDishId:undefined;
    if(refersToItem&&context.lastDisplayedResults.length>1&&!selectedReference){
      return {intent:plan.intent,reply:"Which displayed dish do you mean? Please choose an option by number.",tool_activity:["Clarification requested"]};
    }
    const candidate=index===undefined
      ? selectedReference||(refersToItem&&context.lastDisplayedResults.length===1?context.lastDisplayedResults[0].id:undefined)||context.selectedDishId
      : context.lastDisplayedResults[index]?.id||context.options[index];
    if(candidate){
      try{
        const cart=commerce.addToCart(userId,candidate,1,activeBudgetFor(userId,context.budget,context),requestId);
        context.selectedDishId=candidate;context.selectedItems=[...new Set([...context.selectedItems,candidate])];
        context.pendingConfirmationId=undefined;context.awaitingConfirmation=false;saveConversationContext(userId,context);
        return {intent:plan.intent,reply:`Added ${cart.items.find(row=>row.id===candidate)?.name||"the selected dish"} to your cart.`,cart,tool_activity:["Validating selected dish","Adding to cart"]};
      }catch(error:any){return {intent:plan.intent,reply:errorReply(error),tool_activity:["Add to cart rejected"]};}
    }
    if(context.resultType==="restaurants"&&context.options.length){
      return {intent:plan.intent,reply:"Choose a restaurant to browse its actual menu; I won't add a restaurant itself to your cart.",tool_activity:["Restaurant selection required"]};
    }
    const followFilters=mergeSearchFilters(context.searchFilters,plan.filters,true);
    const options=searchResults(userId,"dishes",followFilters,context) as any[];
    context.resultType="dishes";context.searchFilters=followFilters;context.resultIds=options.map((row:any)=>row.id);context.options=context.resultIds.slice(0,pageSize);context.page=0;
    saveConversationContext(userId,context);
    const reply=options.length
      ? index!==undefined&&options.length<=index
        ? `There ${options.length===1?"is only 1 matching option":"are only "+options.length+" matching options"}, so there isn't a second option to add. Choose one shown or relax a filter. Nothing has been added.`
        : "Choose a matching dish below and I can add it. Nothing has been added yet."
      : "I couldn't find a matching dish to add.";
    return {intent:plan.intent,reply,resultType:"dishes",options:options.slice(0,pageSize),totalResults:options.length,hasMore:options.length>pageSize,remainingResults:Math.max(0,options.length-pageSize),tool_activity:["Searching actual menu dishes","Waiting for explicit item selection"]};
  }
  if(plan.intent==="SHOW_MORE") {
    if(!context.resultType||!context.searchFilters)return {intent:plan.intent,reply:"There are no search results to continue. Start by asking for restaurants or dishes.",tool_activity:["No previous result set"]};
    if((context.page+1)*context.pageSize>=context.totalResults)return {intent:plan.intent,reply:"There are no more results.",hasMore:false,tool_activity:["No additional results"]};
    const page=context.page+1;
    const result=renderPage(userId,context,page);
    saveConversationContext(userId,context);
    return {intent:plan.intent,...result};
  }
  if(plan.intent==="SHOW_PREVIOUS") {
    if(!context.resultType||!context.searchFilters)return {intent:plan.intent,reply:"There is no previous result page.",tool_activity:["No previous result set"]};
    if(context.page===0)return {intent:plan.intent,...renderPage(userId,context,0),reply:"You are already on the first page."};
    const result=renderPage(userId,context,Math.max(0,context.page-1));
    saveConversationContext(userId,context);
    return {intent:plan.intent,...result};
  }
  if(plan.intent==="SHOW_MENU") {
    const restaurantIds=context.selectedRestaurantId?[context.selectedRestaurantId]:
      context.resultType==="restaurants"?context.lastDisplayedResults.map(item=>item.id):
      [...new Set(context.lastDisplayedResults.map(item=>item.restaurantId).filter((id):id is string=>Boolean(id)))];
    if(restaurantIds.length!==1)return {intent:plan.intent,reply:"Which restaurant's menu would you like to see? Choose a restaurant card first.",tool_activity:["Restaurant selection required"]};
    if(context.resultType!=="restaurants")context.restaurantIds=[restaurantIds[0]];
    return {intent:plan.intent,...renderRestaurantMenu(userId,context,restaurantIds[0])};
  }

  const isSearch=plan.intent.startsWith("SEARCH_")||plan.intent==="EXCLUDE_DISH";
  if(isSearch) {
    const continuing=plan.isFollowUp&&Boolean(context.resultType);
    if(!continuing)resetSearchContext(context,plan.explicitBudget);
    const previousType=context.resultType;
    const nextType=plan.resultType||(continuing?previousType:"dishes") as ResultType;
    if(/\b(their|those restaurants|these restaurants)\b/i.test(text)&&previousType==="restaurants"){
      context.restaurantIds=[...context.options];
    }
    context.searchFilters=mergeSearchFilters(context.searchFilters,plan.filters,continuing);
    if(plan.filters.clearFilters.includes("price"))context.budget=undefined;
    if(plan.filters.clearFilters.includes("all"))context.budget=undefined;
    context.resultType=nextType;
    context.page=0;
    if(nextType==="restaurants"&&context.searchFilters.diet==="nonveg"){
      context.searchFilters.diet="nonveg";
    }
    const response=renderPage(userId,context,0);
    saveConversationContext(userId,context);
    if(response.totalResults===0){
      if(response.location_availability&&!response.location_availability.available){
        return {intent:plan.intent,...response,tool_activity:["Checking delivery availability","Search not run outside the service area"]};
      }
      return {intent:plan.intent,reply:noResultsReply(nextType,context.searchFilters),resultType:nextType,options:[],restaurants:[],totalResults:0,hasMore:false,tool_activity:["Applying hard constraints","No matching database results"]};
    }
    let reply=response.reply;
    if(context.searchFilters.mainCourse)reply=`${reply} The dataset has no meal-course field; these are actual dishes selected by meal-style dish names.`;
    return {intent:plan.intent,...response,reply};
  }

  saveConversationContext(userId,context);
  return {intent:"GENERAL_FOOD_QUESTION" as const,reply:"Could you tell me whether you want restaurant recommendations or dish suggestions?",tool_activity:["Clarification requested"]};
}

export function addRecommendedDish(userId:string,dishId:string,conversationId?:string,requestId?:string) {
  const context=getConversationContext(userId,conversationId);
  if((!context.options.includes(dishId)&&!context.resultIds.includes(dishId))||context.resultType!=="dishes")throw Object.assign(new Error("That dish is not in your current recommendation list"),{status:400});
  const cart=commerce.addToCart(userId,dishId,1,activeBudgetFor(userId,context.budget,context),requestId);
  context.selectedDishId=dishId;context.selectedItems=[...new Set([...context.selectedItems,dishId])];
  context.pendingConfirmationId=undefined;context.awaitingConfirmation=false;saveConversationContext(userId,context);
  return {cart,dish:cart.items.find(item=>item.id===dishId),conversation_id:context.conversationId,budget:budgetSummaryFor(userId,context)};
}

function renderRestaurantMenu(userId:string,context:ConversationContext,restaurantId:string) {
  if(!context.restaurantIds.includes(restaurantId))throw Object.assign(new Error("Choose a restaurant from the current search results"),{status:400});
  const availability=commerce.deliveryAvailabilityForUser(userId);
  if(!availability.available)throw Object.assign(new Error(locationFailure(availability)),{status:409,code:"DELIVERY_UNAVAILABLE"});
  const restaurant=commerce.getMenu(restaurantId);
  context.restaurantIds=[restaurantId];context.selectedRestaurantId=restaurantId;context.resultType="dishes";context.page=0;
  const result=renderPage(userId,context,0,`Menu options from ${restaurant.name}.`);
  saveConversationContext(userId,context);
  return {restaurant:restaurant.name,...result,conversation_id:context.conversationId};
}

export function showRestaurantMenu(userId:string,restaurantId:string,conversationId?:string) {
  const context=getConversationContext(userId,conversationId);
  return renderRestaurantMenu(userId,context,restaurantId);
}
