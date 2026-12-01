const es = navigator.language.startsWith('es');
const pt = navigator.language.startsWith('pt');
const T = {
  off: es ? 'No conectada. Tu ot podrá usar sitios con tus sesiones, en una ventana suya.' : pt ? 'Não conectada. Seu ot poderá usar sites com suas sessões, numa janela dele.' : 'Not connected. Your ot will be able to use websites with your sessions, in a window of its own.',
  on: (n) => (es ? `Conectada: ${n} puede usar la web por ti.` : pt ? `Conectada: ${n} pode usar a web por você.` : `Connected: ${n} can use the web for you.`),
  away: (n) => (es ? `Emparejada con ${n}, pero el ot no está corriendo.` : pt ? `Pareada com ${n}, mas o ot não está rodando.` : `Paired with ${n}, but the ot is not running.`),
  connect: es ? 'Conectar con mi ot' : pt ? 'Conectar com meu ot' : 'Connect to my ot',
  wait: es ? 'Acepta en la burbuja de tu ot…' : pt ? 'Aceite na bolha do seu ot…' : 'Say yes in your ot’s bubble…',
  unpair: es ? 'Desconectar' : pt ? 'Desconectar' : 'Disconnect',
  pet: es ? 'No encuentro a tu ot: ¿está corriendo? (7ots pet)' : pt ? 'Não encontro seu ot: ele está rodando? (7ots pet)' : 'Can’t find your ot: is it running? (7ots pet)',
  rejected: es ? 'Rechazado.' : pt ? 'Recusado.' : 'Rejected.',
};
const $ = (id) => document.getElementById(id);
async function render(msg) {
  const { token, name, online } = await chrome.storage.local.get(['token', 'name', 'online']);
  $('state').innerHTML = '';
  const dot = document.createElement('span');
  dot.className = `dot${token && online ? ' on' : ''}`;
  $('state').append(dot, msg || (token ? (online ? T.on(name) : T.away(name)) : T.off));
  $('go').textContent = token ? T.unpair : T.connect;
  $('go').className = token ? 'off' : '';
  $('go').disabled = false;
}
$('go').addEventListener('click', async () => {
  const { token } = await chrome.storage.local.get('token');
  if (token) return chrome.runtime.sendMessage({ type: 'unpair' }).then(() => render());
  $('go').disabled = true;
  $('state').textContent = T.wait;
  const r = await chrome.runtime.sendMessage({ type: 'pair' });
  render(r?.ok ? null : r?.error === 'pet' ? T.pet : r?.error === 'rejected' ? T.rejected : String(r?.error || ''));
});
render();
