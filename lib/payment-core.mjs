export const MANUAL_PAYMENT_METHODS = ['alipay_qr', 'creem', 'paypal_qr'];

export function isSupportedPaymentMethod(value) {
  return MANUAL_PAYMENT_METHODS.includes(value);
}

export function getPaymentMethodLabel(method, language = 'zh-CN') {
  const english = !language.startsWith('zh');
  if (method === 'creem') return 'Creem';
  if (method === 'paypal_qr') return english ? 'PayPal QR code' : 'PayPal 收款码';
  return english ? 'Alipay QR code' : '支付宝收款码';
}

export function normalizePaymentReference(method, value) {
  const reference = value.trim();
  if (method === 'creem') return /^[A-Za-z0-9_-]{8,64}$/.test(reference) ? reference : null;
  return /^[A-Za-z0-9-]{8,64}$/.test(reference) ? reference.toUpperCase() : null;
}

export function formatPaymentAmount(amountCents, currency = 'CNY') {
  const amount = (Number(amountCents || 0) / 100).toFixed(2);
  return currency === 'USD' ? `$${amount} USD` : `¥${amount} CNY`;
}
