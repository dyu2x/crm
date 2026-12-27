import test from 'node:test';
import assert from 'node:assert/strict';
import { isMesinaPaymentMessage } from '../src/utils/paymentBridge.mjs';

test('accepts case-insensitive mfp prefix after trimming',()=>{
  assert.equal(isMesinaPaymentMessage(' mfp - Invoice 123 '),true);
  assert.equal(isMesinaPaymentMessage('MFP'),true);
  assert.equal(isMesinaPaymentMessage('MfP payment ref 123'),true);
});
test('rejects missing, partial, or embedded prefix',()=>{
  assert.equal(isMesinaPaymentMessage(''),false);
  assert.equal(isMesinaPaymentMessage('mf'),false);
  assert.equal(isMesinaPaymentMessage('customer payment - mfp'),false);
  assert.equal(isMesinaPaymentMessage('mesina farms payment'),false);
  assert.equal(isMesinaPaymentMessage(null),false);
});
