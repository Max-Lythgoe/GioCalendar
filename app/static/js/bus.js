export function emit(name, detail = undefined) {
  window.dispatchEvent(new CustomEvent(`giocalendar:${name}`, { detail }));
}

export function on(name, handler) {
  const wrapped = (event) => handler(event.detail);
  window.addEventListener(`giocalendar:${name}`, wrapped);
  return () => window.removeEventListener(`giocalendar:${name}`, wrapped);
}
