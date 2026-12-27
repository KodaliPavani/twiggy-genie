import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bot, CheckCircle2, Clock, History, LogOut, MapPin, PackageCheck, Plus, RefreshCw, Send, ShieldCheck, ShoppingBag, Sparkles, Trash2, User, Settings, X, XCircle } from "lucide-react";
import { apiRequest, callMcpTool } from "./api";
import AuthView from "./AuthView";
import OrdersView, { type OrderRecord } from "./OrdersView";
import ProfileView from "./ProfileView";

const api = import.meta.env.VITE_API_URL || "http://localhost:4000";
type Account = { id: string; email: string; name: string };
type Item = { id: string; cart_item_id: string; name: string; restaurant_name?: string; quantity: number; price: number; is_deliverable:boolean };
type FoodOption = { id: string; name: string; restaurant_name: string; price: number; rating: number; spice_level: number; veg_type: string; allergens: string[]; prep_minutes: number; eta_minutes: number; eta_is_approximate:boolean };
type RestaurantOption = { id: string; name: string; cuisine: string; rating: number; price_band: number; city: string; is_open: boolean; dish_count: number };
type ChatMessage = { role: "user" | "assistant"; text: string; options?: FoodOption[]; restaurants?: RestaurantOption[]; totalResults?: number; remainingResults?: number; hasMore?: boolean; resultType?: "restaurants" | "dishes"; cart?: Cart };
type BudgetSummary = {
  profile_default_budget: number | null;
  request_budget: number | null;
  active_budget: number | null;
  source: "request" | "profile" | "none";
};
type Cart = { items: Item[]; subtotal: number; delivery_fee: number; total: number; estimated_delivery_time: number | null; estimated_delivery_time_approximate:boolean; is_deliverable:boolean; budget?: BudgetSummary };
type OrderPreview = {
  confirmation_id: string;
  items: Item[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  estimated_delivery_time: number | null;
  estimated_delivery_time_approximate?: boolean;
  delivery_address?: string | null;
  delivery_city?: string | null;
  warnings?: string[];
  expiry_time: string;
  requires_reconfirmation: boolean;
  budget_limit: number | null;
  budget_applies_to: "final_payable";
};
type Profile = { user_id: string; name: string; email: string };
type LocationAvailability = {status:"available"|"unsupported_city"|"no_restaurants_nearby"|"location_unavailable";city:string;supported:boolean;available:boolean;nearbyRestaurantCount:number;radiusKm:number;source?:"address_coordinates"|"city_center"};
const emptyCart: Cart = { items: [], subtotal: 0, delivery_fee: 0, total: 0, estimated_delivery_time: null, estimated_delivery_time_approximate:false, is_deliverable:true };
const emptyBudget: BudgetSummary = { profile_default_budget: null, request_budget: null, active_budget: null, source: "none" };
const nonCancellableStatuses = new Set(["DELIVERED", "CANCELLED"]);
const formatInr = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

export default function App() {
  const [user, setUser] = useState<Account | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [page, setPage] = useState<"chat" | "profile" | "track" | "history">("chat");
  const [activeOrdersCount, setActiveOrdersCount] = useState(0);
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [cart, setCart] = useState<Cart>(emptyCart);
  const [budget, setBudget] = useState<BudgetSummary>(emptyBudget);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [orderNotice, setOrderNotice] = useState<string>("");
  const [cartError, setCartError] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [location, setLocation] = useState<LocationAvailability | null>(null);
  const addingLockRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [preview, activeOrder]);

  async function refresh(targetConversationId = conversationId) {
    const query = targetConversationId ? `?conversation_id=${encodeURIComponent(targetConversationId)}` : "";
    const response = await apiRequest(api, `/api/cart${query}`);
    if (response.ok) {
      const data = await response.json() as Cart;
      setCart(data);
      if (data.budget) setBudget(data.budget);
    }
  }

  async function refreshActiveOrdersCount() {
    const response = await apiRequest(api, "/api/orders");
    if (!response.ok) return;
    const data = await response.json();
    if (Array.isArray(data)) {
      setActiveOrdersCount(data.filter((order: OrderRecord) => !nonCancellableStatuses.has(order.status)).length);
    }
  }

  async function refreshLocation() {
    const response = await apiRequest(api, "/api/location/availability");
    if (!response.ok) throw new Error("Could not check delivery availability.");
    setLocation(await response.json());
  }

  async function loadAuthenticatedUser(): Promise<boolean> {
    const response = await apiRequest(api, "/api/auth/session");
    if (!response.ok) {
      setUser(null);
      setCart(emptyCart);
      setBudget(emptyBudget);
      return false;
    }
    const data = await response.json();
    const savedConversationId = localStorage.getItem(`twiggy_conversation_${data.user.id}`) || "";
    setUser(data.user);
    setConversationId(savedConversationId);
    setPage("chat");
    setCartError("");
    await refresh(savedConversationId);
    void refreshActiveOrdersCount().catch(() => {});
    try { await refreshLocation(); } catch { setLocation(null); }
    return true;
  }

  useEffect(() => {
    localStorage.removeItem("twiggy_token");
    loadAuthenticatedUser().catch(() => setUser(null)).finally(() => setAuthLoading(false));
  }, []);

  async function browseMenu(restaurantId: string) {
    const response = await apiRequest(api, "/api/agent/restaurant-menu", {
      method: "POST",
      body: JSON.stringify({ restaurant_id: restaurantId, conversation_id: conversationId || undefined })
    });
    const data = await response.json();
    if (data.conversation_id && user) {
      setConversationId(data.conversation_id);
      localStorage.setItem(`twiggy_conversation_${user.id}`, data.conversation_id);
    }
    if (response.ok) setMessages(current => [...current, { role: "assistant", text: data.reply || `Menu for ${data.restaurant}.`, options: data.options, restaurants: data.restaurants, totalResults: data.totalResults, remainingResults: data.remainingResults, hasMore: data.hasMore, resultType: data.resultType }]);
    else setMessages(current => [...current, { role: "assistant", text: data.error || "Could not retrieve that menu." }]);
  }

  async function send(text = input) {
    if (!text.trim() || !user || loading) return;
    setMessages(current => [...current, { role: "user", text }]);
    setInput("");
    setCartError("");
    setLoading(true);
    try {
      const response = await apiRequest(api, "/api/agent/message", {
        method: "POST",
        body: JSON.stringify({ message: text, conversation_id: conversationId || undefined, request_id: crypto.randomUUID() })
      });
      const data = await response.json();
      if (data.location_availability) setLocation(data.location_availability);
      if (data.conversation_id) {
        setConversationId(data.conversation_id);
        localStorage.setItem(`twiggy_conversation_${user.id}`, data.conversation_id);
      }
      if (data.budget) setBudget(data.budget);
      setMessages(current => [...current, { role: "assistant", text: data.reply || data.error || "Sorry, I could not complete that.", options: data.options, restaurants: data.restaurants, totalResults: data.totalResults, remainingResults: data.remainingResults, hasMore: data.hasMore, resultType: data.resultType, cart: data.cart }]);
      if (data.preview) {
        setPreview(data.preview);
        setOrderNotice("");
      }
      if (data.order) {
        setActiveOrder(data.order);
        if (data.intent === "CONFIRM_ORDER") {
          setPreview(null);
          setOrderNotice(`Order placed successfully! Order ID: ${data.order.id}`);
          void refreshActiveOrdersCount().catch(() => {});
        } else if (data.intent === "CANCEL_ORDER") {
          setOrderNotice(`Order ${data.order.id} has been cancelled.`);
          void refreshActiveOrdersCount().catch(() => {});
        }
      }
      if (data.cart) {
        setCart(data.cart);
        if (data.intent === "ADD_TO_CART" || data.intent === "UPDATE_QUANTITY" || data.intent === "REMOVE_FROM_CART") {
          setPreview(null);
        }
      }
      await refresh(data.conversation_id || conversationId);
    } catch {
      setMessages(current => [...current, { role: "assistant", text: "I could not reach Genie. Please try again." }]);
    } finally {
      setLoading(false);
    }
  }

  async function requestOrderPreview() {
    if (!cart.items.length || previewLoading || cartBusy) return;
    setCartError("");
    setOrderNotice("");
    setPreviewLoading(true);
    try {
      const data = await callMcpTool<OrderPreview>(api, "preview_order", {
        conversation_id: conversationId || undefined
      });
      setPreview(data);
      setPage("chat");
      setMessages(current => [...current, {
        role: "assistant",
        text: `Order preview ready: food subtotal ₹${data.subtotal} + delivery fee ₹${data.delivery_fee} = final payable ₹${data.total}. Please review and click "Confirm Order" to place your order.`
      }]);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not preview your order.";
      setCartError(message);
      setMessages(current => [...current, { role: "assistant", text: message }]);
      await refresh();
    } finally {
      setPreviewLoading(false);
    }
  }

  async function confirmOrder() {
    if (!preview || confirming) return;
    setCartError("");
    setConfirming(true);
    try {
      const order = await callMcpTool<OrderRecord>(api, "place_order", {
        confirmation_id: preview.confirmation_id
      });
      setPreview(null);
      setActiveOrder(order);
      setOrderNotice(`Order placed successfully! Order ID: ${order.id}`);
      setMessages(current => [...current, {
        role: "assistant",
        text: `Order placed successfully! Order ID: ${order.id}. Final payable: ₹${order.total}. Status: ${order.status}.`
      }]);
      await refresh();
      void refreshActiveOrdersCount().catch(() => {});
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Order could not be placed.";
      setCartError(message);
      if (/expired|already been used|invalid confirmation|cart changed/i.test(message)) {
        setPreview(null);
      }
      setMessages(current => [...current, { role: "assistant", text: message }]);
      await refresh();
    } finally {
      setConfirming(false);
    }
  }

  async function trackActiveOrder(orderId = activeOrder?.id) {
    if (!orderId || tracking) return;
    setCartError("");
    setTracking(true);
    try {
      const order = await callMcpTool<OrderRecord>(api, "track_order", { order_id: orderId });
      setActiveOrder(order);
      setOrderNotice(`Order status updated: ${order.status}`);
      setMessages(current => [...current, {
        role: "assistant",
        text: `Tracking order ${order.id}: current status is ${order.status}.`
      }]);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not track your order.";
      setCartError(message);
      setMessages(current => [...current, { role: "assistant", text: message }]);
    } finally {
      setTracking(false);
    }
  }

  async function cancelActiveOrder(orderId = activeOrder?.id) {
    if (!orderId || cancelling) return;
    setCartError("");
    setCancelling(true);
    try {
      const order = await callMcpTool<OrderRecord>(api, "cancel_order", { order_id: orderId });
      setActiveOrder(order);
      setOrderNotice(`Order ${order.id} has been cancelled.`);
      setMessages(current => [...current, {
        role: "assistant",
        text: `Order ${order.id} has been cancelled.`
      }]);
      void refreshActiveOrdersCount().catch(() => {});
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Order could not be cancelled.";
      setCartError(message);
      setMessages(current => [...current, { role: "assistant", text: message }]);
    } finally {
      setCancelling(false);
    }
  }

  async function addOption(dishId: string) {
    if (addingLockRef.current || cartBusy) return;
    addingLockRef.current = true;
    setAddingDishId(dishId);
    setCartBusy(true);
    setCartError("");
    try {
      const response = await apiRequest(api, "/api/agent/add-option", {
        method: "POST",
        body: JSON.stringify({ dish_id: dishId, conversation_id: conversationId || undefined, request_id: crypto.randomUUID() })
      });
      const data = await response.json();
      if (data.conversation_id && user) {
        setConversationId(data.conversation_id);
        localStorage.setItem(`twiggy_conversation_${user.id}`, data.conversation_id);
      }
      if (data.budget) setBudget(data.budget);
      if (response.ok) {
        setCart(data.cart);
        setPreview(null);
        setMessages(current => [...current, { role: "assistant", text: `Added ${data.dish?.name || "the selected dish"} to your cart.` }]);
      } else {
        const message = data.error || "Could not add that item.";
        setCartError(message);
        setMessages(current => [...current, { role: "assistant", text: message }]);
      }
      await refresh(data.conversation_id || conversationId);
    } catch {
      setCartError("Could not reach the server to add that item.");
    } finally {
      addingLockRef.current = false;
      setAddingDishId(null);
      setCartBusy(false);
    }
  }

  async function remove(itemId: string) {
    if (cartBusy) return;
    setCartBusy(true);
    setCartError("");
    try {
      const response = await apiRequest(api, `/api/cart/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
      if (response.ok) {
        setCart(await response.json());
        setPreview(null);
      } else {
        const data = await response.json().catch(() => ({}));
        setCartError(data.error || "Could not remove that item.");
      }
      await refresh();
    } finally {
      setCartBusy(false);
    }
  }

  async function changeQuantity(item: Item, quantity: number) {
    if (cartBusy) return;
    if (quantity < 1) return remove(item.cart_item_id);
    setCartBusy(true);
    setCartError("");
    try {
      const response = await apiRequest(api, `/api/cart/items/${encodeURIComponent(item.cart_item_id)}`, {
        method: "PUT",
        body: JSON.stringify({ quantity, conversation_id: conversationId || undefined })
      });
      const data = await response.json();
      if (response.ok) {
        setCart(data);
        setPreview(null);
      } else {
        const message = data.error || "Could not update quantity.";
        setCartError(message);
        setMessages(current => [...current, { role: "assistant", text: message }]);
      }
      await refresh();
    } finally {
      setCartBusy(false);
    }
  }

  async function clearEntireCart() {
    if (cartBusy || !cart.items.length) return;
    setCartBusy(true);
    setCartError("");
    try {
      const response = await apiRequest(api, "/api/cart", { method: "DELETE" });
      if (response.ok) {
        setCart(await response.json());
        setPreview(null);
      } else {
        setCartError("Could not clear your cart.");
      }
      await refresh();
    } finally {
      setCartBusy(false);
    }
  }

  async function newChat() {
    try {
      const response = await apiRequest(api, "/api/agent/reset", { method: "POST", body: "{}" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not start a new conversation.");
      setConversationId(data.conversation_id);
      if (user) localStorage.setItem(`twiggy_conversation_${user.id}`, data.conversation_id);
      if (data.budget) setBudget(data.budget);
      setPage("chat");
      setMessages([]);
      setPreview(null);
      setCartError("");
      await refresh(data.conversation_id);
    } catch (reason) {
      setMessages(current => [...current, { role: "assistant", text: reason instanceof Error ? reason.message : "Could not start a new conversation." }]);
    }
  }

  async function logout() {
    const response = await apiRequest(api, "/api/auth/logout", { method: "POST", body: "{}" });
    if (!response.ok) {
      const data = await response.json();
      setMessages(current => [...current, { role: "assistant", text: data.error || "Could not securely end your session." }]);
      return;
    }
    setUser(null);
    setPage("chat");
    setMessages([]);
    setCart(emptyCart);
    setBudget(emptyBudget);
    setPreview(null);
    setActiveOrder(null);
    setActiveOrdersCount(0);
    setOrderNotice("");
    setCartError("");
    setConversationId("");
  }

  if (authLoading) return <main className="auth-page"><div className="auth-card">Checking your session...</div></main>;
  if (!user) return <AuthView api={api} onAuthenticated={loadAuthenticatedUser}/>;
  if (page === "profile") return <ProfileView api={api} onBack={() => { setPage("chat"); void refresh(conversationId); void refreshLocation().catch(() => setLocation(null)); }} onLogout={logout} onSaved={(profile: Profile) => { setUser({ id: profile.user_id, name: profile.name, email: profile.email }); void refresh(conversationId); void refreshLocation().catch(() => setLocation(null)); }}/>;

  return <div className={`app-shell ${page === "track" || page === "history" ? "orders-mode" : ""}`}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><strong>Twiggy Genie</strong></div>
      <button type="button" className="new-chat" onClick={newChat}><Plus size={16}/> New Chat</button>
      <nav className="sidebar-nav" aria-label="Main navigation">
        <button
          type="button"
          className={`sidebar-nav-btn ${page === "track" ? "active" : ""}`}
          aria-current={page === "track" ? "page" : undefined}
          onClick={() => setPage("track")}
        >
          <PackageCheck size={16}/> Track Placed Orders
          {activeOrdersCount > 0 && <span className="nav-badge" aria-label={`${activeOrdersCount} active orders`}>{activeOrdersCount}</span>}
        </button>
        <button
          type="button"
          className={`sidebar-nav-btn ${page === "history" ? "active" : ""}`}
          aria-current={page === "history" ? "page" : undefined}
          onClick={() => setPage("history")}
        >
          <History size={16}/> Order History
        </button>
      </nav>
      <div className="history">
        <span>Recent Chats</span>
        <button type="button" className={page === "chat" ? "active" : ""} aria-current={page === "chat" ? "page" : undefined} onClick={() => setPage("chat")}>Food planning</button>
      </div>
      <div className="side-bottom">
        <div className="account-label"><User size={16}/><span>{user.name}</span></div>
        <button type="button" onClick={() => setPage("profile")}><Settings size={16}/> Settings</button>
        <button type="button" onClick={logout}><LogOut size={16}/> Log out</button>
      </div>
    </aside>
    <main className="chat">
      <header><div><p>Genie</p><span><i/> Online</span><span className={`location-indicator ${location?.available ? "available" : "unavailable"}`} title={location?.source === "city_center" ? "Approximate city-center location; update your profile with coordinates for a precise estimate." : undefined}>{location ? location.status === "available" ? `Delivery: ${location.city}${location.source === "city_center" ? " · approximate" : ""}` : location.status === "unsupported_city" ? `Unavailable in ${location.city || "your city"}` : location.status === "no_restaurants_nearby" ? "No nearby restaurants" : "Location unavailable" : "Checking delivery location..."}</span></div><div className="header-actions">
        <button className="account-action" onClick={() => setPage("profile")} aria-label="Settings"><Settings size={17}/><span>Settings</span></button>
        <button className="account-action" onClick={logout} aria-label="Log out"><LogOut size={17}/><span>Log out</span></button>
        <button className="cart-count" aria-label="Cart"><ShoppingBag size={18}/><b>{cart.items.reduce((count, item) => count + item.quantity, 0)}</b></button>
      </div></header>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        <button type="button" onClick={newChat}><Plus size={14}/> New Chat</button>
        <button type="button" className={page === "chat" ? "active" : ""} onClick={() => setPage("chat")}><Bot size={14}/> Genie</button>
        <button type="button" className={page === "track" ? "active" : ""} onClick={() => setPage("track")}><PackageCheck size={14}/> Track{activeOrdersCount > 0 ? ` (${activeOrdersCount})` : ""}</button>
        <button type="button" className={page === "history" ? "active" : ""} onClick={() => setPage("history")}><History size={14}/> History</button>
      </nav>
      {page === "track" || page === "history" ? (
        <OrdersView
          api={api}
          mode={page}
          conversationId={conversationId}
          onCartUpdated={() => refresh(conversationId)}
          onOrdersCountChanged={setActiveOrdersCount}
          onOrderMutated={order => { if (activeOrder?.id === order.id) setActiveOrder(order); }}
          onGoToCart={() => setPage("chat")}
        />
      ) : <>
      <section className="messages">
        {!messages.length && <div className="welcome"><div className="welcome-icon"><Bot size={28}/></div><h1>What can we get you?</h1><p>Find safe, delicious food and order without the guesswork.</p>
          <div className="suggestions">{["Find vegetarian dinner", "A spicy meal under ₹300", "Vegetarian food under ₹350", "Track my order"].map(suggestion => <button key={suggestion} onClick={() => send(suggestion)}>{suggestion}</button>)}</div>
        </div>}
        {messages.map((message, index) => <div key={index} className={`message ${message.role}`}><div className="avatar">{message.role === "assistant" ? <Bot size={17}/> : "U"}</div><div className="message-content"><div className="bubble">{message.text}</div>
          {message.restaurants?.length ? <div className="food-options restaurant-options">{message.restaurants.map(restaurant => <article className="food-card restaurant-card" key={restaurant.id}><div className="food-card-head"><strong>{restaurant.name}</strong><b>★ {restaurant.rating}</b></div><span>{restaurant.cuisine} · {restaurant.city}</span><div className="food-meta"><span>Price band {restaurant.price_band}/4</span><span>{restaurant.is_open ? "Open now" : "Closed"}</span><span>{restaurant.dish_count} suitable dishes</span></div><button onClick={() => browseMenu(restaurant.id)}>View menu</button></article>)}</div> : null}
          {message.options?.length ? <div className="food-options">{message.options.map(option => <article className="food-card" key={option.id}><div className="food-card-head"><strong>{option.name}</strong><b>₹{option.price}</b></div><span>{option.restaurant_name}</span><div className="food-meta"><span>★ {option.rating}</span><span>Spice {option.spice_level}/5</span><span>{option.veg_type}</span><span><Clock size={13}/> ETA {option.eta_minutes} min{option.eta_is_approximate ? " · approx." : ""}</span><span>Prep {option.prep_minutes} min</span><span>Allergens: {option.allergens.length ? option.allergens.join(", ") : "none listed"}</span></div><button disabled={addingDishId !== null || cartBusy} onClick={() => addOption(option.id)}>{addingDishId === option.id ? "Adding..." : "Add to cart"}</button></article>)}</div> : null}
          {message.hasMore && <button className="show-more" onClick={() => send("Show more")}>Show more ({message.remainingResults ?? Math.max(0, (message.totalResults || 0) - ((message.restaurants || message.options || []).length))} remaining)</button>}
          {message.cart && <div className="bubble cart-reply">{message.cart.items.map((item: Item) => <div key={item.id}>{item.name} × {item.quantity} (₹{item.price} each) — ₹{item.price * item.quantity}</div>)}<div>Food subtotal ₹{message.cart.subtotal}</div><div>Delivery fee ₹{message.cart.delivery_fee}</div><strong>Final payable ₹{message.cart.total}</strong></div>}
        </div></div>)}
        {loading && <div className="message assistant"><div className="avatar"><Bot size={17}/></div><div className="bubble typing"><i/><i/><i/></div></div>}
        {preview && <section className="preview order-preview-card" aria-label="Order Preview">
          <div className="order-card-header">
            <div className="order-card-title"><ShieldCheck size={18}/><strong>Order Preview</strong></div>
            <button type="button" className="icon-close" aria-label="Close order preview" onClick={() => setPreview(null)} disabled={confirming}><X size={16}/></button>
          </div>
          <div className="preview-items">
            {preview.items.map(item => <div className="preview-item-row" key={item.id}>
              <span>{item.name} × {item.quantity} <small>(₹{item.price} each)</small></span>
              <b>₹{item.price * item.quantity}</b>
            </div>)}
          </div>
          <div className="preview-meta">
            <div><MapPin size={14}/><span><strong>Delivery address:</strong> {preview.delivery_address ? `${preview.delivery_address}${preview.delivery_city ? `, ${preview.delivery_city}` : ""}` : preview.delivery_city || "Not specified"}</span></div>
            {preview.estimated_delivery_time != null && <div><Clock size={14}/><span><strong>ETA:</strong> ~{preview.estimated_delivery_time} min{preview.estimated_delivery_time_approximate ? " (approx.)" : ""}</span></div>}
            <div className="preview-subtle">Preview expires at {new Date(preview.expiry_time).toLocaleTimeString()}</div>
          </div>
          <div className="preview-breakdown">
            <div><span>Food subtotal</span><b>₹{preview.subtotal}</b></div>
            <div><span>Delivery fee</span><b>₹{preview.delivery_fee}</b></div>
            {budget.profile_default_budget != null && <div className="preview-budget-note">Profile default budget: {formatInr(budget.profile_default_budget)}</div>}
            {budget.request_budget != null && <div className="preview-budget-note">Current request budget: {formatInr(budget.request_budget)}</div>}
            <div className="preview-budget-note">Active order limit: {preview.budget_limit != null ? formatInr(preview.budget_limit) : "No limit"} (applies to final payable amount)</div>
            <div className="preview-final"><span>Final payable</span><b>₹{preview.total}</b></div>
          </div>
          {preview.warnings && preview.warnings.length > 0 && <div className="preview-warnings" role="alert">
            {preview.warnings.map((warning, idx) => <div key={idx}><AlertTriangle size={14}/><span>{warning}</span></div>)}
          </div>}
          <div className="preview-actions">
            <button type="button" className="secondary-button" onClick={() => setPreview(null)} disabled={confirming}>Cancel</button>
            <button type="button" className="confirm-order-btn" onClick={confirmOrder} disabled={confirming}>{confirming ? "Placing order..." : "Confirm Order"}</button>
          </div>
        </section>}
        {activeOrder && <section className={`order-status-card ${activeOrder.status === "CANCELLED" ? "cancelled" : ""}`} aria-label="Order Status">
          <div className="order-card-header">
            <div className="order-card-title">
              {activeOrder.status === "CANCELLED" ? <XCircle size={18}/> : <CheckCircle2 size={18}/>}
              <strong>{activeOrder.status === "CANCELLED" ? "Order Cancelled" : "Order Confirmed"}</strong>
              <span className={`status-badge status-${activeOrder.status.toLowerCase()}`}>{activeOrder.status}</span>
            </div>
            <button type="button" className="icon-close" aria-label="Dismiss order summary" onClick={() => setActiveOrder(null)}><X size={16}/></button>
          </div>
          {orderNotice && <p className="order-notice">{orderNotice}</p>}
          <div className="order-id-row"><span>Order ID</span><code>{activeOrder.id}</code></div>
          {activeOrder.items?.length > 0 && <div className="preview-items">
            {activeOrder.items.map(item => <div className="preview-item-row" key={item.id}>
              <span>{item.name} × {item.quantity} <small>(₹{item.unit_price} each)</small></span>
              <b>₹{item.unit_price * item.quantity}</b>
            </div>)}
          </div>}
          <div className="preview-breakdown">
            <div><span>Food subtotal</span><b>₹{activeOrder.subtotal}</b></div>
            <div><span>Delivery fee</span><b>₹{activeOrder.delivery_fee}</b></div>
            <div className="preview-final"><span>Final payable</span><b>₹{activeOrder.total}</b></div>
            {activeOrder.estimated_delivery && <div className="preview-subtle"><Clock size={13}/> Estimated delivery: ~{activeOrder.estimated_delivery} min</div>}
          </div>
          {activeOrder.history?.length > 0 && <div className="order-history">
            <span><PackageCheck size={14}/> Status timeline</span>
            <ul>
              {activeOrder.history.map(entry => <li key={entry.id}><b>{entry.status}</b><span>{new Date(entry.changed_at).toLocaleTimeString()}</span></li>)}
            </ul>
          </div>}
          <div className="preview-actions">
            <button type="button" className="secondary-button" onClick={() => trackActiveOrder(activeOrder.id)} disabled={tracking || cancelling}><RefreshCw size={14}/>{tracking ? "Tracking..." : "Track Order"}</button>
            {!nonCancellableStatuses.has(activeOrder.status) && <button type="button" className="cancel-order-btn" onClick={() => cancelActiveOrder(activeOrder.id)} disabled={cancelling || tracking}><XCircle size={14}/>{cancelling ? "Cancelling..." : "Cancel Order"}</button>}
          </div>
        </section>}
        <div ref={messagesEndRef}/>
      </section>
      <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}><input value={input} onChange={event => setInput(event.target.value)} placeholder="Ask Genie for food..." aria-label="Message Genie"/><button disabled={loading}><Send size={18}/></button></form>
      </>}
    </main>
    <aside className="cart-panel">
      <div className="cart-title"><h2>Your cart</h2>{cart.items.length > 0 && <button type="button" aria-label="Clear cart" disabled={cartBusy} onClick={clearEntireCart}><Trash2 size={16}/></button>}</div>
      <div className={`budget-summary ${budget.source === "request" ? "request-override" : ""}`} aria-label="Budget summary">
        <div className="budget-row">
          <span>Profile default budget</span>
          <b>{budget.profile_default_budget != null ? formatInr(budget.profile_default_budget) : "Not set"}</b>
        </div>
        {budget.request_budget != null && <div className="budget-row request-row">
          <span>Current request budget</span>
          <b>{formatInr(budget.request_budget)}</b>
        </div>}
        <div className="budget-row active-row">
          <span>Active order limit</span>
          <b>{budget.active_budget != null ? formatInr(budget.active_budget) : "No limit"}</b>
        </div>
        {budget.active_budget != null && cart.items.length > 0 && <div className={`budget-row remaining-row ${cart.total > budget.active_budget ? "over" : ""}`}>
          <span>{cart.total > budget.active_budget ? "Over budget by" : "Remaining"}</span>
          <b>{formatInr(Math.abs(budget.active_budget - cart.total))}</b>
        </div>}
      </div>
      {cartError && <div className="cart-error" role="alert"><AlertTriangle size={14}/><span>{cartError}</span></div>}
      {cart.items.length ? <><div className="cart-items">{cart.items.map(item => <div className="cart-item" key={item.cart_item_id}>
          <div className="cart-item-info">
            <b>{item.name}</b>
            {item.restaurant_name && <span className="cart-restaurant">{item.restaurant_name}</span>}
            <span>₹{item.price} × {item.quantity}</span>
            {item.is_deliverable===false&&<span className="delivery-warning">Not deliverable to this location</span>}
          </div>
          <div className="cart-item-right">
            <strong>₹{item.price * item.quantity}</strong>
            <div className="qty-controls">
              <button type="button" disabled={cartBusy} onClick={() => changeQuantity(item, item.quantity - 1)} aria-label={`Decrease ${item.name}`}>−</button>
              <span className="qty-value" aria-label={`Quantity of ${item.name}`}>{item.quantity}</span>
              <button type="button" disabled={cartBusy} onClick={() => changeQuantity(item, item.quantity + 1)} aria-label={`Increase ${item.name}`}>+</button>
              <button type="button" disabled={cartBusy} onClick={() => remove(item.cart_item_id)} aria-label={`Remove ${item.name}`}><Trash2 size={14}/></button>
            </div>
          </div>
        </div>)}</div>
        <div className="totals">
          <div><span>Food subtotal</span><b>₹{cart.subtotal}</b></div>
          <div><span>Delivery fee</span><b>₹{cart.delivery_fee}</b></div>
          <div className="grand"><span>Final payable</span><b>₹{cart.total}</b></div>
          {cart.items.length>0&&!cart.is_deliverable&&<div className="delivery-warning">Some cart items are outside your delivery area and cannot be ordered.</div>}
          {cart.estimated_delivery_time && <div className="eta"><Clock size={14}/> ~{cart.estimated_delivery_time} min{cart.estimated_delivery_time_approximate ? " · approx." : ""}</div>}
          <button type="button" className="checkout-btn" disabled={cartBusy || previewLoading || !cart.is_deliverable} onClick={requestOrderPreview}>
            {previewLoading ? "Preparing preview..." : "Preview Order"}
          </button>
        </div>
      </> : <div className="empty-cart"><ShoppingBag size={34}/><b>Your cart is empty</b><span>Add something delicious</span></div>}
    </aside>
  </div>;
}
