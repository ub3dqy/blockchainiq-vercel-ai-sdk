const connect = document.querySelector('#connect');
const pay = document.querySelector('#pay');
const example = document.querySelector('#example');
const status = document.querySelector('#status');
const calendarLink = document.querySelector('#calendar');
const walletLabel = document.querySelector('#wallet-label');
const walletChoice = document.querySelector('#wallet-choice');
const wallets = [];
let wallet;
let selected;
let connecting = false;
let canConnect = false;

class ExpiredSignatureError extends Error {}

const utc = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });

function say(message) {
  status.textContent = message;
}

function make(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

async function post(path, data) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
  });
  const result = await response.json();
  if (path === '/submit' && response.status === 409 && result.code === 'SIGNATURE_EXPIRED') {
    throw new ExpiredSignatureError(result.error);
  }
  if (!response.ok) throw new Error(result.error ?? 'The local wallet request failed.');
  return result;
}

function registerWallet(provider, name) {
  if (typeof provider?.request !== 'function' || wallets.includes(provider)) return;
  walletChoice.add(new Option(name, String(wallets.length)));
  wallets.push(provider);
  if (wallet || !canConnect) return;
  walletLabel.hidden = wallets.length < 2;
  connect.disabled = connecting;
  say('');
}

window.addEventListener('eip6963:announceProvider', ({ detail }) => {
  const name = typeof detail?.info?.name === 'string' ? detail.info.name.slice(0, 60) : 'Browser wallet';
  registerWallet(detail?.provider, name);
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

function findLegacyWallet() {
  if (wallets.length === 0) registerWallet(window.ethereum, 'Browser wallet');
}
findLegacyWallet();
window.addEventListener('ethereum#initialized', findLegacyWallet, { once: true });

function showReport({ report, calendar }, isExample) {
  const stamp = (iso) => utc.format(new Date(iso));
  document.querySelector('#report-title').textContent = isExample ? 'Example handoff' : 'Market handoff';
  document.querySelector('#snapshot').textContent = `Snapshot ${stamp(report.asOf)} UTC · through ${stamp(report.windowEndsAt)} UTC`;

  const { windows, leadMinutes, followUpMinutes } = report.coverage;
  let planNote = `UTC · ${leadMinutes} min before and ${followUpMinutes} min after each event`;
  if (report.coverage.status !== 'ready') {
    planNote = 'This snapshot cannot be used to schedule coverage. Check the source timestamp.';
  } else if (windows.length === 0) {
    planNote = 'No timed events met the importance filter.';
  }
  document.querySelector('#coverage-note').textContent = planNote;
  document.querySelector('#coverage').replaceChildren(...windows.map((block) => {
    const row = make('li');
    const events = make('ul', undefined, 'plain-list');
    for (const item of block.events) {
      events.append(make('li', `${stamp(item.atUtc)} · ${item.title} (importance ${item.importance})`));
    }
    row.append(make('span', `${stamp(block.startsAt)} – ${stamp(block.endsAt)}`, 'window-time'), events);
    return row;
  }));

  document.querySelector('#unconfirmed-section').hidden = report.eventsWithoutReliableTime.length === 0;
  document.querySelector('#unconfirmed').replaceChildren(...report.eventsWithoutReliableTime.map((item) => {
    const time = item.timeET ? ` ${item.timeET}` : '';
    return make('li', `${item.dateET}${time} ET · ${item.title}`);
  }));

  document.querySelector('#watchlist').replaceChildren(...report.watchlist.map((item) => {
    const row = make('tr');
    const symbol = make('th', item.symbol);
    symbol.scope = 'row';
    let source = item.priceSource ?? 'Source unavailable';
    if (source === 'coingecko') source = 'CoinGecko';
    if (source === 'biq') source = 'Blockchain IQ pool';
    symbol.append(make('span', source, 'source'));
    row.append(symbol, make('td', item.priceUsd === null ? '—' : usd.format(item.priceUsd)));
    for (const rate of [item.change24hPct, item.change7dPct, item.change30dPct]) {
      row.append(make('td', rate === null ? '—' : `${percent.format(rate)}%`));
    }
    return row;
  }));

  document.querySelector('#flags-section').hidden = report.sourceFlags.length === 0;
  document.querySelector('#flags').replaceChildren(...report.sourceFlags.map((flag) => make('li', flag)));
  if (calendarLink.hasAttribute('href')) URL.revokeObjectURL(calendarLink.href);
  calendarLink.hidden = !calendar;
  if (calendar) {
    calendarLink.href = URL.createObjectURL(new Blob([calendar], { type: 'text/calendar;charset=utf-8' }));
  } else {
    calendarLink.removeAttribute('href');
  }
  document.querySelector('#report').hidden = false;
}

example.addEventListener('click', async () => {
  example.disabled = true;
  const wasDisabled = pay.disabled;
  pay.disabled = true;
  try {
    const response = await fetch('/example', { redirect: 'error' });
    if (!response.ok) throw new Error('Could not open the example report.');
    showReport(await response.json(), true);
  } catch (error) {
    say(error.message);
  } finally {
    example.disabled = false;
    pay.disabled = wasDisabled;
  }
});

async function checkNetwork(provider) {
  if (await provider.request({ method: 'eth_chainId' }) !== '0x2105') {
    throw new Error('Select Base Mainnet in your wallet and try again.');
  }
}

connect.addEventListener('click', async () => {
  connecting = true;
  connect.disabled = true;
  walletChoice.disabled = true;
  try {
    const provider = wallets[Number(walletChoice.value)];
    const [account] = await provider.request({ method: 'eth_requestAccounts' });
    if (!account) throw new Error('Select a wallet account.');
    await checkNetwork(provider);
    wallet = provider;
    selected = account;
    connect.hidden = true;
    walletLabel.hidden = true;
    pay.hidden = false;
    say(`Selected wallet: ${selected}`);
  } catch (error) {
    say(error.message ?? 'Could not connect to the wallet.');
    connect.disabled = false;
    walletChoice.disabled = false;
  } finally {
    connecting = false;
  }
});

pay.addEventListener('click', async () => {
  pay.disabled = true;
  example.disabled = true;
  let nonce;
  let submitted = false;
  try {
    await checkNetwork(wallet);
    const [account] = await wallet.request({ method: 'eth_accounts' });
    if (account?.toLowerCase() !== selected.toLowerCase()) {
      throw new Error('Switch back to the selected wallet account.');
    }
    say('Checking the quote and wallet balance…');
    const typedData = await post('/prepare', { payer: selected });
    nonce = typedData.message.nonce;
    typedData.types.EIP712Domain = [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ];
    say('Check the amount and recipient in your wallet before signing.');
    const signature = await wallet.request({
      method: 'eth_signTypedData_v4',
      params: [selected, JSON.stringify(typedData)],
    });
    say('Checking the payment on Base…');
    submitted = true;
    const result = await post('/submit', { nonce, signature });
    showPayment(result, false);
  } catch (error) {
    if (submitted && error instanceof ExpiredSignatureError) {
      submitted = false;
    } else if (nonce && !submitted) {
      await post('/cancel', { nonce }).catch(() => {});
    }
    const message = error.message ?? 'The wallet request failed.';
    say(submitted ? `${message} Reload to check for a saved report or run npm run verify.` : message);
  } finally {
    example.disabled = false;
    if (!submitted) pay.disabled = false;
  }
});

function showPayment(result, reopened) {
  canConnect = false;
  connect.hidden = true;
  walletLabel.hidden = true;
  pay.hidden = true;
  example.hidden = true;
  showReport(result, false);
  document.querySelector('#transaction').href = result.settlement.explorer;
  document.querySelector('#receipt').hidden = false;
  const { amount } = result.settlement;
  if (reopened) {
    document.querySelector('#report-title').textContent = 'Saved market handoff';
    const when = result.report.checkedAt.slice(0, 16).replace('T', ' ');
    say(`Saved on ${when} UTC · ${amount} verified on Base · Prices and dates are from the original brief.`);
  } else if (!result.saved) {
    say('Payment verified on Base. Could not save the report. Copy it from the terminal before closing.');
  } else {
    say(`Payment verified on Base · ${amount} · Report saved. Run npm run wallet to reopen it.`);
  }
}

async function openCheckout() {
  try {
    const result = await post('/status', {});
    if (result.state === 'saved') {
      showPayment(result, true);
      return;
    }
    example.disabled = false;
    if (result.state !== 'empty') {
      connect.hidden = true;
      const note = result.state === 'pending'
        ? 'The report is waiting for payment verification.'
        : 'A payment attempt was recorded. No report is available yet.';
      say(`${note} Run npm run verify, then reload this page.`);
      return;
    }
    canConnect = true;
    walletLabel.hidden = wallets.length < 2;
    connect.disabled = wallets.length === 0;
    if (!wallets.length) say('Open this page with a Base wallet to buy a brief. You can view the example here.');
  } catch {
    connect.hidden = true;
    say('Could not read the local payment records. Run npm run report for details.');
  }
}

void openCheckout();
