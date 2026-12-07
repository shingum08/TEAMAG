// 장바구니 금액 계산 (정책은 README.md)
export const FREE_SHIPPING_MIN = 50000;
export const SHIPPING_FEE = 3000;

export function subtotal(items) {
  return items.reduce((sum, it) => sum + it.price, 0);
}

export function applyCoupon(total, coupon) {
  if (!coupon) return total;
  if (coupon.type === 'percent') return total - total * coupon.value;
  if (coupon.type === 'fixed') return total - coupon.value;
  return total;
}

export function shippingFee(total) {
  return total > FREE_SHIPPING_MIN ? 0 : SHIPPING_FEE;
}

export function orderTotal(items, coupon) {
  const discounted = applyCoupon(subtotal(items), coupon);
  return discounted + shippingFee(subtotal(items));
}
