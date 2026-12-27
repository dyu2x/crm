import test from 'node:test';
import assert from 'node:assert/strict';
import { isPaymentNoteMessage } from '../src/utils/paymentBridge.mjs';

test('accepts case-insensitive mfp prefix after trimming',()=>{
  assert.equal(isPaymentNoteMessage(' mfp - Invoice 123 '),true);
  assert.equal(isPaymentNoteMessage('MFP'),true);
  assert.equal(isPaymentNoteMessage('MfP payment ref 123'),true);
});
test('rejects missing, partial, or embedded prefix',()=>{
  assert.equal(isPaymentNoteMessage(''),false);
  assert.equal(isPaymentNoteMessage('mf'),false);
  assert.equal(isPaymentNoteMessage('customer payment - mfp'),false);
  assert.equal(isPaymentNoteMessage('mesina farms payment'),false);
  assert.equal(isPaymentNoteMessage(null),false);
});
