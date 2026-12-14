const DEBIT_RULES = [
  ['Interest', ['INTEREST', 'FINANCE CHARGE']],
  ['Fees/GST', ['GST', 'IGST', 'CGST', 'SGST', 'MARKUP', 'FEE', 'SURCHARGE', 'CHARGES']],
  ['Software/Subscriptions', ['AMAZON WEB', 'AMAZONWEB', 'AMAZONAWS', 'AWS', 'ATLASSIAN', 'GOOGLE PLAY', 'GOOGLEPLAY', 'GOOGLE CLOUD', 'OPENAI', 'CHATGPT', 'NAMECHEAP', 'NAME-CHEAP', 'GODADDY', 'MICROSOFT', 'ADOBE', 'GITHUB', 'DIGITALOCEAN', 'HOSTINGER', 'ANTHROPIC', 'CLAUDE']],
  ['Insurance', ['INSU', 'INSURANCE', 'LIC OF', 'POLICY']],
  ['Travel', ['IMMIGRATION', 'AIRLINE', 'AIRWAYS', 'INDIGO', 'IRCTC', 'MAKEMYTRIP', 'GOIBIBO', 'UBER', 'OLA ', 'HOTEL', 'RAPIDO', 'VISA FEE']],
  ['Food/Dining', ['PIZZA', 'FOOD', 'ZOMATO', 'SWIGGY', 'RESTAURANT', 'CAFE', 'DOMINOS', 'MCDONALD', 'KFC', 'BEVERAGE']],
  ['Fuel', ['PETROL', 'FUEL', 'BPCL', 'HPCL', 'IOCL', 'INDIAN OIL', 'BHARAT PETROLEUM']],
  ['Telecom/Utilities', ['AIRTEL', 'JIO', 'VODAFONE', 'ELECTRICITY', 'TORRENT POWER', 'DGVCL', 'GAS', 'BROADBAND']],
  ['Medical', ['PHARMA', 'HOSPITAL', 'MEDICAL', 'APOLLO', 'CLINIC', 'MEDPLUS']],
  ['Groceries', ['DMART', 'BIGBASKET', 'BLINKIT', 'ZEPTO', 'GROCER', 'SUPERMARKET']],
  ['Shopping', ['AMAZON', 'FLIPKART', 'WESTSIDE', 'TRENT', 'MYNTRA', 'AJIO', 'RELIANCE', 'CROMA', 'MEESHO', 'NYKAA']],
  ['Entertainment', ['NETFLIX', 'SPOTIFY', 'HOTSTAR', 'BOOKMYSHOW', 'PVR', 'INOX']],
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hit = (d, k) => new RegExp('(^|[^A-Z])' + esc(k)).test(d) || (k.length > 5 && d.includes(k));

export function categorize(desc, isCredit) {
  const d = desc.toUpperCase();
  if (isCredit) {
    if (/REVERSAL|REFUND|CASHBACK|WAIVE/.test(d)) return 'Refund/Reversal';
    if (/PAYMENT|FUND TRANSFER|AUTODEBIT|NEFT|IMPS|UPI/.test(d) || /^DP0/.test(d)) return 'Payment';
    if (/FEE|GST/.test(d)) return 'Refund/Reversal';
    for (const [cat, keys] of DEBIT_RULES) if (cat !== 'Fees/GST' && cat !== 'Interest' && keys.some((k) => d.includes(k))) return 'Refund/Reversal';
    return 'Payment';
  }
  for (const [cat, keys] of DEBIT_RULES) if (keys.some((k) => hit(d, k))) return cat;
  return 'Other';
}
