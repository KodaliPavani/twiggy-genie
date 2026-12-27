import { describe,it,expect } from "vitest";
import { extractIntent } from "./services/intent.js";

describe("deterministic food intent extraction",()=>{
  const cuisines=["South Indian","North Indian","Chinese"];
  it.each([
    ["Show me best restaurants","SEARCH_RESTAURANTS","restaurants"],
    ["Find South Indian restaurants","SEARCH_BY_CUISINE","restaurants"],
    ["Show me something in non veg","SEARCH_BY_DIET","dishes"],
    ["Find vegetarian food","SEARCH_BY_DIET","dishes"],
    ["Show me chicken dishes","SEARCH_BY_INGREDIENT","dishes"],
    ["Show me paneer dishes","SEARCH_BY_DISH_NAME","dishes"],
    ["Show me chapathi","SEARCH_BY_DISH_NAME","dishes"],
    ["Show me roti","SEARCH_BY_DISH_NAME","dishes"],
    ["Show me chiken dishes","SEARCH_BY_INGREDIENT","dishes"],
    ["Is there anything with chicken included?","SEARCH_BY_INGREDIENT","dishes"],
    ["Chicken biryani","SEARCH_BY_DISH_NAME","dishes"],
    ["Show spicy chicken dishes","SEARCH_BY_SPICE","dishes"],
    ["Main course","SEARCH_DISHES","dishes"],
    ["Show me food under ₹300","SEARCH_BY_PRICE","dishes"],
    ["Find Jain-friendly dishes","SEARCH_BY_DIET","dishes"],
    ["Show me food without peanuts","SEARCH_BY_ALLERGEN","dishes"],
    ["Other than dosa","EXCLUDE_DISH","dishes"],
    ["Exclude sweets","EXCLUDE_DISH","dishes"],
    ["Without dosa","EXCLUDE_DISH","dishes"],
    ["Show more","SHOW_MORE",undefined],
    ["Show previous","SHOW_PREVIOUS",undefined],
    ["Add the second option","ADD_TO_CART",undefined],
    ["Add the second one","ADD_TO_CART",undefined],
    ["I want the second option","ADD_TO_CART",undefined],
    ["I want vegetarian food under ₹300","SEARCH_BY_PRICE","dishes"],
    ["I want spicy chicken dishes","SEARCH_BY_SPICE","dishes"],
    ["I want to order vegetarian food under ₹300","SEARCH_BY_PRICE","dishes"],
    ["Checkout","PREVIEW_ORDER",undefined],
    ["Preview my order","PREVIEW_ORDER",undefined],
    ["Proceed to checkout","PREVIEW_ORDER",undefined],
    ["Remove that","REMOVE_FROM_CART",undefined],
    ["What's my total?","VIEW_CART",undefined]
  ])("classifies %s", (message,intent,resultType)=>{
    const extracted=extractIntent(message,cuisines,"dishes");
    expect(extracted.intent).toBe(intent);
    if(resultType)expect(extracted.resultType).toBe(resultType);
  });

  it("extracts hard search constraints without inferring an order action",()=>{
    const chicken=extractIntent("Show spicy chicken dishes");
    expect(chicken.filters.ingredients).toContain("chicken");
    expect(chicken.filters.minSpiceLevel).toBe(4);
    const budget=extractIntent("Show me food under ₹300");
    expect(budget.explicitBudget).toBe(300);
    const peanutFree=extractIntent("Show me food without peanuts");
    expect(peanutFree.filters.allergens).toContain("peanut");
    expect(extractIntent("Show me paneer dishes").filters.dishTerms).toContain("paneer");
    expect(extractIntent("Show me chapathi").filters.dishTerms).toContain("chapathi");
    expect(extractIntent("Show me roti").filters.dishTerms).toContain("roti");
    expect(extractIntent("Something with chicken").intent).toBe("SEARCH_BY_INGREDIENT");
  });

  it("extracts contextual filters and category exclusions without replacing search type",()=>{
    const open=extractIntent("Which are currently open?",cuisines,"restaurants");
    expect(open.resultType).toBe("restaurants");
    expect(open.filters.openOnly).toBe(true);
    const sweets=extractIntent("Exclude sweets",cuisines,"dishes");
    expect(sweets.isFollowUp).toBe(true);
    expect(sweets.filters.excludedCategories).toContain("sweets");
    const dosa=extractIntent("Without dosa",cuisines,"dishes");
    expect(dosa.filters.excludedTerms).toContain("dosa");
    expect(dosa.filters.dishTerms).not.toContain("dosa");
    const cuisine=extractIntent("Don't show Chinese food",["Chinese"],"restaurants");
    expect(cuisine.filters.excludedCuisines).toContain("Chinese");
    expect(cuisine.filters.cuisine).toBeUndefined();
    const spice=extractIntent("Remove spicy dishes",cuisines,"dishes");
    expect(spice.filters.maxSpiceLevel).toBe(3);
    expect(spice.filters.minSpiceLevel).toBeUndefined();
    const closed=extractIntent("No restaurants that are closed",cuisines,"restaurants");
    expect(closed.resultType).toBe("restaurants");
    expect(closed.filters.openOnly).toBe(true);
    const cleared=extractIntent("Clear price filter",cuisines,"dishes");
    expect(cleared.filters.clearFilters).toContain("price");
    expect(cleared.filters.dishTerms).not.toContain("rice");
  });

  it("distinguishes order-budget changes from saved profile-budget changes",()=>{
    const active=extractIntent("Actually increase my order budget to ₹1,000",cuisines,"dishes");
    expect(active.explicitBudget).toBe(1000);
    expect(active.isFollowUp).toBe(true);
    const profile=extractIntent("Update my profile budget to ₹1,200");
    expect(profile.intent).toBe("UPDATE_PROFILE_BUDGET");
    expect(profile.profileBudgetUpdate).toBe(1200);
    expect(profile.explicitBudget).toBeUndefined();
    const etaOnly=extractIntent("Show me food under 30 minutes");
    expect(etaOnly.explicitBudget).toBeUndefined();
    expect(etaOnly.filters.maxEta).toBe(30);
  });

  it("recognizes multi-turn constraint refinements without treating a new specific search as a follow-up",()=>{
    expect(extractIntent("Make it spicy",cuisines,"dishes").isFollowUp).toBe(true);
    expect(extractIntent("Show something without peanuts",cuisines,"dishes").isFollowUp).toBe(true);
    expect(extractIntent("Show me spicy chicken biryani",cuisines,"dishes").isFollowUp).toBe(false);
  });
});
