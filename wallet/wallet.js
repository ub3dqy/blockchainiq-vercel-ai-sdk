const connect = document.querySelector('#connect');
const pay = document.querySelector('#pay');
const status = document.querySelector('#status');
const wallet = window.ethereum;
let selected;

function say(message) {
  status.textContent = message;
}

async function post(path, data) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The local wallet request failed.');
  return result;
}

if (!wallet?.request) {
  connect.disabled = true;
  say('No browser wallet is available in this tab. Open this page in your existing Base wallet browser.');
}

connect.addEventListener('click', async () => {
  connect.disabled = true;
  try {
    [selected] = await wallet.request({ method: 'eth_requestAccounts' });
    if (!selected) throw new Error('Select a wallet account.');
    if (await wallet.request({ method: 'eth_chainId' }) !== '0x2105') {
      throw new Error('Select Base Mainnet in your wallet and connect again.');
    }
    connect.hidden = true;
    pay.hidden = false;
    say(`Selected wallet: ${selected}`);
  } catch (error) {
    say(error.message);
    connect.disabled = false;
  }
});

pay.addEventListener('click', async () => {
  pay.disabled = true;
  try {
    say('Checking the quote and wallet balance…');
    const typedData = await post('/prepare', { payer: selected });
    typedData.types.EIP712Domain = [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ];
    say('Review the amount and recipient in your wallet before signing.');
    const signature = await wallet.request({
      method: 'eth_signTypedData_v4',
      params: [selected, JSON.stringify(typedData)],
    });
    say('Checking the payment on Base…');
    const { settlement } = await post('/submit', { signature });
    say(`Verified payment: ${settlement.transaction}`);
  } catch (error) {
    say(error.message);
  }
});
