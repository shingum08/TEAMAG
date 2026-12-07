import test from 'node:test';
import assert from 'node:assert/strict';
import { subtotal, applyCoupon } from '../src/cart.mjs';

test('상품 금액은 가격 × 수량의 합', () => {
  assert.equal(subtotal([{ price: 12000, qty: 2 }, { price: 3000, qty: 1 }]), 27000);
});

test('10% 쿠폰', () => {
  assert.equal(applyCoupon(30000, { type: 'percent', value: 10 }), 27000);
});
