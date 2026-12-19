// IndexNow ping (Bing/Yandex). Key is public by design: https://crm.ghulam-mustafa.com/1538028a71384ba19e4f2223c7043d7a.txt
// Usage after deploy: node scripts/indexnow-ping.mjs
const KEY = '1538028a71384ba19e4f2223c7043d7a';
const HOST = 'crm.ghulam-mustafa.com';
const urlList = [
  'https://crm.ghulam-mustafa.com/',
  'https://crm.ghulam-mustafa.com/ai-bookkeeping-from-bank-statements',
  'https://crm.ghulam-mustafa.com/bank-statement-to-profit-report',
  'https://crm.ghulam-mustafa.com/bookkeeping-for-small-business-malaysia',
  'https://crm.ghulam-mustafa.com/register',
  'https://crm.ghulam-mustafa.com/privacy',
  'https://crm.ghulam-mustafa.com/terms',
  'https://crm.ghulam-mustafa.com/contact',
];
const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
});
console.log('IndexNow status', res.status);
if (![200, 202].includes(res.status)) process.exit(1);
