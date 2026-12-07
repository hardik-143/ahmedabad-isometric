// Startup settings. WebGL framebuffer AA and the resident geometry tier are fixed per session.
const storageKey = 'amd-graphics-v1';
export const presetNames = ['Low', 'Medium', 'High', 'Ultra'];
export const options = {
  resolution: ['75%', '90%', '100%', 'High DPI'],
  shadows: ['Off', '1,024 px', '2,048 px', '4,096 px'],
  shadowDistance: ['35 m', '55 m', '80 m', '110 m'],
  texture: ['Standard filtering', '2× anisotropic', '1K scan atlas · 4×', '2K scan atlas · 8×'],
  vegetation: presetNames, buildings: presetNames,
  view: ['600 m', '900 m', '1,250 m', '1,550 m'],
  water: presetNames, reflections: ['Off', 'Sky', 'Environment', 'Detailed environment'],
  fixtures: ['Baked only', 'Two nearby lights', 'Four nearby lights'],
  aa: ['Off', 'On'], ao: ['Off', 'On'], post: ['Off', 'Night bloom'],
  adaptive: ['Fixed resolution', 'Adaptive resolution'],
};
const labels = {
  resolution: 'Resolution', shadows: 'Shadow map', shadowDistance: 'Shadow range', texture: 'Surface textures',
  vegetation: 'Vegetation', buildings: 'Building detail', view: 'View distance', water: 'Water',
  reflections: 'Reflections', fixtures: 'Street and market lights', aa: 'Anti-aliasing', ao: 'Contact occlusion', post: 'Post-processing', adaptive: 'Resolution scaling',
};
function preset(name) {
  const level = presetNames.indexOf(name);
  const values = Object.fromEntries(Object.keys(options).map((k) => [k, level]));
  return { ...values, shadows: [1, 1, 2, 3][level], aa: +(level > 0), ao: +(level > 0), post: +(level === 3), fixtures: [0,0,1,2][level], adaptive: 1 };
}
function initialTier() {
  const threads = navigator.hardwareConcurrency || 4;
  const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  if (!window.WebGL2RenderingContext || threads <= 2 || (navigator.deviceMemory || 8) <= 3) return 'Low';
  if (mobile || threads < 6) return 'Medium';
  return 'High';
}
function validated(saved, base) {
  return Object.fromEntries(Object.keys(options).map((key) => {
    const value = saved?.[key];
    return [key, Number.isInteger(value) && value >= 0 && value < options[key].length ? value : base[key]];
  }));
}
function readChoice() {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; } catch { return {}; }
}
const selected = readChoice();
const query = new URLSearchParams(location.search);
const forced = query.has('lq') ? 'Low' : query.has('hq') ? 'High' : null;
const savedName = presetNames.includes(selected.name) || selected.name === 'Custom' ? selected.name : 'Auto';
const name = forced || savedName;
const tier = presetNames.includes(name) ? name : initialTier();
export const graphics = Object.freeze({
  preset: name, tier, ...(name === 'Custom' ? validated(selected.values, preset(tier)) : preset(tier)),
});
export const shadowMapSize = [0, 1024, 2048, 4096][graphics.shadows];
export const shadowReach = [35, 55, 80, 110][graphics.shadowDistance];
export const viewDistance = [600, 900, 1250, 1550][graphics.view];
export function resolutionLimit(dpr) {
  return [0.75, 0.9, Math.min(dpr, 1.35), Math.min(dpr, 1.8)][graphics.resolution];
}
export function bindGraphicsMenu(form, onRestart, onClose) {
  let draft;
  const presetSelect = form.elements.namedItem('preset');
  const list = form.querySelector('.graphics-options');
  const selectOption = (text, value) => new Option(text, value);
  for (const n of ['Auto', ...presetNames, 'Custom']) presetSelect.add(selectOption(n === 'Auto' ? 'Auto (' + initialTier() + ')' : n, n));
  for (const [key, items] of Object.entries(options)) {
    const label = document.createElement('label');
    label.append(labels[key]);
    const input = document.createElement('select'); input.name = key;
    items.forEach((item, i) => input.add(selectOption(item, i)));
    input.onchange = () => { draft[key] = Number(input.value); presetSelect.value = 'Custom'; };
    label.append(input); list.append(label);
  }
  const display = () => { for (const key of Object.keys(options)) form.elements.namedItem(key).value = draft[key]; };
  presetSelect.onchange = () => {
    if (presetSelect.value !== 'Custom') draft = preset(presetSelect.value === 'Auto' ? initialTier() : presetSelect.value);
    display();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    try { localStorage.setItem(storageKey, JSON.stringify({name: presetSelect.value, values: draft})); }
    catch { form.querySelector('output').textContent = 'Your browser could not save the settings.'; return; }
    if (event.submitter?.value === 'restart') onRestart(); else onClose();
  };
  return () => {
    const saved = readChoice();
    const current = ['Auto', 'Custom', ...presetNames].includes(saved.name) ? saved.name : name;
    draft = current === 'Custom' ? validated(saved.values, graphics) : preset(current === 'Auto' ? initialTier() : current);
    presetSelect.value = current; form.querySelector('output').textContent = ''; display();
  };
}
