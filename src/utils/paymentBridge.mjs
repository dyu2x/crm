export function isPaymentNoteMessage(value) {
  if (typeof value !== 'string') return false;
  return value.normalize('NFKC').trim().toLocaleLowerCase('en-US').startsWith('mfp');
}
