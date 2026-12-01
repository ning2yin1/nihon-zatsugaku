export async function connectOffline(status) {
  if (!('serviceWorker' in navigator)) {
    status({ phase: 'unavailable' });
    return () => {};
  }
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'pack-status') status(event.data);
  });
  try {
    await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    const registration = await navigator.serviceWorker.ready;
    const prepare = () => registration.active?.postMessage({ type: 'prepare' });
    prepare();
    window.addEventListener('online', prepare);
    return prepare;
  } catch {
    status({ phase: 'failed', usable: false });
    return () => window.location.reload();
  }
}
