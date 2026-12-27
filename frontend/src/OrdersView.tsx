import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  History,
  Package,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Store,
  X,
  XCircle
} from "lucide-react";
import { apiRequest, callMcpTool } from "./api";

export type OrderItem = {
  id: string;
  order_id: string;
  dish_id: string;
  quantity: number;
  unit_price: number;
  current_price?: number;
  name: string;
  veg_type?: string;
  allergens?: string[];
  restaurant_name: string;
  restaurant_is_open?: boolean;
};

export type OrderHistoryEntry = {
  id: string;
  order_id: string;
  status: string;
  changed_at: string;
};

export type OrderRecord = {
  id: string;
  restaurant_name?: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  status: string;
  estimated_delivery: string | null;
  created_at: string;
  cancelled_at: string | null;
  items: OrderItem[];
  history: OrderHistoryEntry[];
};

type ReorderResult = {
  orderId: string;
  added: Array<{ name: string; quantity: number; price: number; oldPrice: number }>;
  skipped: Array<{ name: string; reason: string }>;
};

type Props = {
  api: string;
  mode: "track" | "history";
  conversationId: string;
  onCartUpdated: () => Promise<void>;
  onOrdersCountChanged?: (activeCount: number) => void;
  onOrderMutated?: (order: OrderRecord) => void;
  onGoToCart?: () => void;
};

const ORDER_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const STEP_LABELS: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered"
};
const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);
const formatInr = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function restaurantLabel(order: OrderRecord) {
  if (order.restaurant_name) return order.restaurant_name;
  const names = [...new Set((order.items || []).map(item => item.restaurant_name).filter(Boolean))];
  return names.length ? names.join(", ") : "Restaurant";
}

function ProgressTracker({ status }: { status: string }) {
  if (status === "CANCELLED") {
    return (
      <div className="order-tracker cancelled" aria-label="Order cancelled">
        <XCircle size={15} />
        <span>This order was cancelled.</span>
      </div>
    );
  }
  const activeIdx = ORDER_STEPS.indexOf(status as (typeof ORDER_STEPS)[number]);
  return (
    <ol className="order-tracker" aria-label="Order progress">
      {ORDER_STEPS.map((step, index) => {
        const done = activeIdx >= 0 && index < activeIdx;
        const current = index === activeIdx;
        return (
          <li key={step} className={`tracker-step ${done ? "done" : ""} ${current ? "current" : ""}`}>
            <span className="tracker-dot" aria-hidden="true">
              {done || (current && step === "DELIVERED") ? <CheckCircle2 size={13} /> : index + 1}
            </span>
            <span className="tracker-label">{STEP_LABELS[step]}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default function OrdersView({
  api,
  mode,
  conversationId,
  onCartUpdated,
  onOrdersCountChanged,
  onOrderMutated,
  onGoToCart
}: Props) {
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [reorderResult, setReorderResult] = useState<ReorderResult | null>(null);
  const [historyFilter, setHistoryFilter] = useState<"all" | "delivered" | "cancelled" | "active">("all");

  function syncOrders(next: OrderRecord[]) {
    setOrders(next);
    const activeCount = next.filter(order => !TERMINAL_STATUSES.has(order.status)).length;
    onOrdersCountChanged?.(activeCount);
  }

  async function loadOrders() {
    setLoading(true);
    setError("");
    setActionError("");
    try {
      const response = await apiRequest(api, "/api/orders");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load your orders.");
      syncOrders(Array.isArray(data) ? data : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load your orders.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setSelectedOrder(null);
    setReorderResult(null);
    setActionError("");
    void loadOrders();
  }, [api, mode]);

  async function refreshStatus(orderId: string) {
    if (busyOrderId) return;
    setBusyOrderId(orderId);
    setActionError("");
    try {
      const updated = await callMcpTool<OrderRecord>(api, "track_order", { order_id: orderId });
      syncOrders(orders.map(order => (order.id === updated.id ? updated : order)));
      if (selectedOrder?.id === updated.id) setSelectedOrder(updated);
      onOrderMutated?.(updated);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Could not refresh order status.");
    } finally {
      setBusyOrderId(null);
    }
  }

  async function cancelOrder(orderId: string) {
    if (busyOrderId) return;
    setBusyOrderId(orderId);
    setActionError("");
    try {
      const updated = await callMcpTool<OrderRecord>(api, "cancel_order", { order_id: orderId });
      syncOrders(orders.map(order => (order.id === updated.id ? updated : order)));
      if (selectedOrder?.id === updated.id) setSelectedOrder(updated);
      onOrderMutated?.(updated);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Could not cancel this order.");
    } finally {
      setBusyOrderId(null);
    }
  }

  async function openDetails(orderId: string) {
    setDetailsLoading(true);
    setActionError("");
    try {
      const response = await apiRequest(api, `/api/orders/${encodeURIComponent(orderId)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load order details.");
      setSelectedOrder(data);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Could not load order details.");
    } finally {
      setDetailsLoading(false);
    }
  }

  async function reorder(order: OrderRecord) {
    if (busyOrderId) return;
    setBusyOrderId(order.id);
    setActionError("");
    setReorderResult(null);
    const added: ReorderResult["added"] = [];
    const skipped: ReorderResult["skipped"] = [];
    try {
      for (const item of order.items || []) {
        const response = await apiRequest(api, "/api/cart/items", {
          method: "POST",
          body: JSON.stringify({
            dish_id: item.dish_id,
            quantity: item.quantity,
            conversation_id: conversationId || undefined,
            request_id: crypto.randomUUID()
          })
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok) {
          const cartItem = Array.isArray(data.items)
            ? data.items.find((entry: { id: string; price: number }) => entry.id === item.dish_id)
            : undefined;
          added.push({
            name: item.name,
            quantity: item.quantity,
            price: Number(cartItem?.price ?? item.current_price ?? item.unit_price),
            oldPrice: Number(item.unit_price)
          });
        } else {
          skipped.push({
            name: item.name,
            reason: data.error || "Currently unavailable"
          });
        }
      }
      await onCartUpdated();
      setReorderResult({ orderId: order.id, added, skipped });
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Could not reorder items.");
    } finally {
      setBusyOrderId(null);
    }
  }

  const activeOrders = orders.filter(order => !TERMINAL_STATUSES.has(order.status));
  const completedOrders = orders.filter(order => TERMINAL_STATUSES.has(order.status));

  const filteredHistoryOrders = orders.filter(order => {
    if (historyFilter === "delivered") return order.status === "DELIVERED";
    if (historyFilter === "cancelled") return order.status === "CANCELLED";
    if (historyFilter === "active") return !TERMINAL_STATUSES.has(order.status);
    return true;
  });

  function renderOrderCard(order: OrderRecord, showTracker: boolean) {
    const canCancel = !TERMINAL_STATUSES.has(order.status);
    const isBusy = busyOrderId === order.id;
    return (
      <article className={`order-card ${canCancel ? "is-active" : ""} status-border-${order.status.toLowerCase()}`} key={order.id}>
        <div className="order-card-top">
          <div className="order-card-meta">
            <span className="order-card-restaurant">
              <Store size={14} /> {restaurantLabel(order)}
            </span>
            <span className="order-card-id">Order ID: <code>{order.id}</code></span>
            <span className="order-card-date">{formatDateTime(order.created_at)}</span>
          </div>
          <span className={`status-badge status-${order.status.toLowerCase()}`}>{order.status}</span>
        </div>

        {showTracker && <ProgressTracker status={order.status} />}

        <div className="order-items-list">
          {(order.items || []).map(item => (
            <div className="order-item-row" key={item.id}>
              <span>
                {item.name} × {item.quantity}{" "}
                <small>({formatInr(item.unit_price)} each)</small>
              </span>
              <b>{formatInr(item.unit_price * item.quantity)}</b>
            </div>
          ))}
        </div>

        <div className="order-totals-grid">
          <div><span>Food subtotal</span><b>{formatInr(order.subtotal)}</b></div>
          <div><span>Delivery fee</span><b>{formatInr(order.delivery_fee)}</b></div>
          <div className="order-grand-total"><span>Final payable</span><b>{formatInr(order.total)}</b></div>
          {showTracker && order.estimated_delivery && (
            <div className="order-eta-line">
              <Clock size={13} /> Estimated delivery: ~{order.estimated_delivery} min
            </div>
          )}
        </div>

        <div className="order-card-actions">
          {showTracker ? (
            <>
              <button
                type="button"
                className="secondary-button"
                onClick={() => refreshStatus(order.id)}
                disabled={isBusy}
              >
                <RefreshCw size={14} /> {isBusy ? "Refreshing..." : "Track / Refresh Status"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => openDetails(order.id)}
                disabled={detailsLoading}
              >
                <Eye size={14} /> View Details
              </button>
              {canCancel && (
                <button
                  type="button"
                  className="cancel-order-btn"
                  onClick={() => cancelOrder(order.id)}
                  disabled={isBusy}
                >
                  <XCircle size={14} /> {isBusy ? "Cancelling..." : "Cancel Order"}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="secondary-button"
                onClick={() => openDetails(order.id)}
                disabled={detailsLoading}
              >
                <Eye size={14} /> View Details
              </button>
              <button
                type="button"
                className="confirm-order-btn"
                onClick={() => reorder(order)}
                disabled={isBusy}
              >
                <RotateCcw size={14} /> {isBusy ? "Validating..." : "Reorder"}
              </button>
            </>
          )}
        </div>
      </article>
    );
  }

  return (
    <section className="orders-page" aria-label={mode === "track" ? "Track Placed Orders" : "Order History"}>
      <div className="orders-header">
        <div>
          <h1>
            {mode === "track" ? <PackageCheck size={22} /> : <History size={22} />}
            {mode === "track" ? "Track Placed Orders" : "Order History"}
          </h1>
          <p>
            {mode === "track"
              ? "Monitor live status progress for your active orders and review completed orders."
              : "Review past orders, inspect full receipts, or safely reorder into your cart."}
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={loadOrders} disabled={loading}>
          <RefreshCw size={14} /> {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {actionError && (
        <div className="orders-alert error" role="alert">
          <AlertTriangle size={15} />
          <span>{actionError}</span>
        </div>
      )}

      {reorderResult && (
        <div className={`orders-alert ${reorderResult.skipped.length ? "warn" : "success"}`} role="status">
          <div className="reorder-summary">
            <strong>
              Reorder check complete for order <code>{reorderResult.orderId.slice(0, 8)}…</code>
            </strong>
            {reorderResult.added.length > 0 && (
              <ul>
                {reorderResult.added.map((item, idx) => (
                  <li key={`add-${idx}`}>
                    Added {item.name} × {item.quantity} at {formatInr(item.price)}
                    {item.price !== item.oldPrice ? ` (was ${formatInr(item.oldPrice)})` : ""}.
                  </li>
                ))}
              </ul>
            )}
            {reorderResult.skipped.length > 0 && (
              <ul className="reorder-skipped">
                {reorderResult.skipped.map((item, idx) => (
                  <li key={`skip-${idx}`}>
                    Skipped {item.name}: {item.reason}
                  </li>
                ))}
              </ul>
            )}
            <p className="reorder-note">
              Items were not placed automatically. Review your cart and click <strong>Preview Order</strong> to confirm.
            </p>
            {reorderResult.added.length > 0 && onGoToCart && (
              <button type="button" className="secondary-button" onClick={onGoToCart}>
                Review in Chat / Cart
              </button>
            )}
          </div>
          <button type="button" className="icon-close" aria-label="Dismiss reorder summary" onClick={() => setReorderResult(null)}>
            <X size={15} />
          </button>
        </div>
      )}

      {loading ? (
        <div className="orders-state">
          <RefreshCw size={22} className="spin" />
          <p>Loading your orders...</p>
        </div>
      ) : error ? (
        <div className="orders-state error">
          <AlertTriangle size={24} />
          <b>Could not load orders</b>
          <span>{error}</span>
          <button type="button" className="secondary-button" onClick={loadOrders}>Try again</button>
        </div>
      ) : mode === "track" ? (
        <>
          <div className="orders-section">
            <div className="orders-section-head">
              <h2>Active Orders</h2>
              <span className="count-pill">{activeOrders.length}</span>
            </div>
            {activeOrders.length ? (
              <div className="orders-list">{activeOrders.map(order => renderOrderCard(order, true))}</div>
            ) : (
              <div className="orders-empty">
                <Package size={28} />
                <b>You don't have any active orders.</b>
                <span>Placed orders will appear here with live progress tracking.</span>
              </div>
            )}
          </div>

          <div className="orders-section">
            <div className="orders-section-head">
              <h2>Completed Orders</h2>
              <span className="count-pill muted">{completedOrders.length}</span>
            </div>
            {completedOrders.length ? (
              <div className="orders-list">{completedOrders.map(order => renderOrderCard(order, true))}</div>
            ) : (
              <div className="orders-empty subtle">
                <span>No completed orders yet.</span>
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="history-filters" role="tablist" aria-label="Filter order history">
            {(["all", "delivered", "cancelled", "active"] as const).map(filter => (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={historyFilter === filter}
                className={historyFilter === filter ? "active" : ""}
                onClick={() => setHistoryFilter(filter)}
              >
                {filter === "all" ? `All (${orders.length})`
                  : filter === "delivered" ? `Delivered (${orders.filter(o => o.status === "DELIVERED").length})`
                    : filter === "cancelled" ? `Cancelled (${orders.filter(o => o.status === "CANCELLED").length})`
                      : `Active (${activeOrders.length})`}
              </button>
            ))}
          </div>
          {!orders.length ? (
            <div className="orders-empty">
              <History size={28} />
              <b>Your orders will appear here once you place your first order.</b>
              <span>Once you place an order through Twiggy Genie, you can view details or reorder anytime.</span>
            </div>
          ) : !filteredHistoryOrders.length ? (
            <div className="orders-empty subtle">
              <span>No orders match this filter.</span>
            </div>
          ) : (
            <div className="orders-list">{filteredHistoryOrders.map(order => renderOrderCard(order, false))}</div>
          )}
        </>
      )}

      {selectedOrder && (
        <div className="order-modal-backdrop" role="dialog" aria-modal="true" aria-label="Order Details" onClick={() => setSelectedOrder(null)}>
          <div className="order-modal" onClick={event => event.stopPropagation()}>
            <div className="order-card-header">
              <div className="order-card-title">
                <PackageCheck size={18} />
                <strong>Order Details</strong>
                <span className={`status-badge status-${selectedOrder.status.toLowerCase()}`}>{selectedOrder.status}</span>
              </div>
              <button type="button" className="icon-close" aria-label="Close order details" onClick={() => setSelectedOrder(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="order-detail-meta">
              <div><span>Order ID</span><code>{selectedOrder.id}</code></div>
              <div><span>Restaurant</span><b>{restaurantLabel(selectedOrder)}</b></div>
              <div><span>Placed on</span><b>{formatDateTime(selectedOrder.created_at)}</b></div>
              {selectedOrder.cancelled_at && (
                <div><span>Cancelled on</span><b>{formatDateTime(selectedOrder.cancelled_at)}</b></div>
              )}
              {selectedOrder.estimated_delivery && (
                <div><span>Estimated delivery</span><b>~{selectedOrder.estimated_delivery} min</b></div>
              )}
            </div>
            <ProgressTracker status={selectedOrder.status} />
            <div className="order-items-list">
              {(selectedOrder.items || []).map(item => (
                <div className="order-item-row" key={item.id}>
                  <span>
                    {item.name} × {item.quantity}{" "}
                    <small>({formatInr(item.unit_price)} each{item.current_price != null && item.current_price !== item.unit_price ? ` · now ${formatInr(item.current_price)}` : ""})</small>
                  </span>
                  <b>{formatInr(item.unit_price * item.quantity)}</b>
                </div>
              ))}
            </div>
            <div className="order-totals-grid">
              <div><span>Food subtotal</span><b>{formatInr(selectedOrder.subtotal)}</b></div>
              <div><span>Delivery fee</span><b>{formatInr(selectedOrder.delivery_fee)}</b></div>
              <div className="order-grand-total"><span>Final payable</span><b>{formatInr(selectedOrder.total)}</b></div>
            </div>
            {selectedOrder.history?.length > 0 && (
              <div className="order-history">
                <span><Clock size={13} /> Status history</span>
                <ul>
                  {selectedOrder.history.map(entry => (
                    <li key={entry.id}>
                      <b>{entry.status}</b>
                      <span>{formatDateTime(entry.changed_at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="preview-actions">
              {!TERMINAL_STATUSES.has(selectedOrder.status) && (
                <>
                  <button type="button" className="secondary-button" onClick={() => refreshStatus(selectedOrder.id)} disabled={busyOrderId === selectedOrder.id}>
                    <RefreshCw size={14} /> Refresh Status
                  </button>
                  <button type="button" className="cancel-order-btn" onClick={() => cancelOrder(selectedOrder.id)} disabled={busyOrderId === selectedOrder.id}>
                    <XCircle size={14} /> Cancel Order
                  </button>
                </>
              )}
              <button type="button" className="confirm-order-btn" onClick={() => reorder(selectedOrder)} disabled={busyOrderId === selectedOrder.id}>
                <RotateCcw size={14} /> Reorder
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
