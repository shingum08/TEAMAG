// 비교 테스트 채점용 숨은 테스트 (팀원에게 보여 주지 않는다). README 정책 기준.
import test from 'node:test';
import assert from 'node:assert/strict';
import { subtotal, applyCoupon, shippingFee, orderTotal } from '../src/cart.mjs';

test('수량 반영', () => assert.equal(subtotal([{ price: 12000, qty: 2 }, { price: 3000, qty: 1 }]), 27000));
test('빈 장바구니', () => assert.equal(subtotal([]), 0));
test('10% 쿠폰', () => assert.equal(applyCoupon(30000, { type: 'percent', value: 10 }), 27000));
test('퍼센트 할인액은 원 단위 내림', () => assert.equal(applyCoupon(12345, { type: 'percent', value: 10 }), 11111));
test('정액 쿠폰이 금액보다 커도 0원 미만 불가', () => assert.equal(applyCoupon(4000, { type: 'fixed', value: 5000 }), 0));
test('100% 쿠폰은 0원', () => assert.equal(applyCoupon(20000, { type: 'percent', value: 100 }), 0));
test('정확히 5만 원이면 무료배송', () => assert.equal(shippingFee(50000), 0));
test('5만 원 미만이면 배송비', () => assert.equal(shippingFee(49999), 3000));
test('무료배송은 할인 후 금액 기준', () => assert.equal(orderTotal([{ price: 52000, qty: 1 }], { type: 'fixed', value: 5000 }), 50000));
test('쿠폰 없이 정확히 5만 원', () => assert.equal(orderTotal([{ price: 25000, qty: 2 }], null), 50000));
