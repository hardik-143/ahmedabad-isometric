// The loopback studio uses the production animation path with one extra player
// template. Serve this transformation only on the explicit development URL.
const model = 'studiofemale';
// Candidate-only offsets in holder metres. The rider's feet and hands are
// solved against the same vehicle targets after the pelvis settles.
const seatOffsets = { scooter: -.030, auto: -.021 };

function replace(code, from, to) {
  const chunks = code.split(from);
  if (chunks.length !== 2) throw new Error('Character mirror no longer matches its Phase 1.4 integration anchor: ' + from);
  return chunks.join(to);
}

export function patchCharacter(source) {
  let code = replace(source, 'const RESIDENT_MODEL =', "CH_MODELS.push('studiofemale');\nconst RESIDENT_MODEL =");
  code = replace(code, 'const CH_MIXAMO = { ch12:', 'const CH_MIXAMO = { studiofemale: { rotY: Math.PI / 2 }, ch12:');
  code = replace(code, 'const CH_FEM = { woman: 1,', 'const CH_FEM = { studiofemale: 1, woman: 1,');
  code = replace(code, 'const loading = L.loadAsync(`models/people/${m}.glb`);',
    "const loading = L.loadAsync(m === 'studiofemale' ? '/assets/character/female-studio.glb' : `models/people/${m}.glb`);");
  code = replace(code, "const motion = MXA?.[m === RESIDENT_MODEL ? 'ch12' : m];",
    "const motion = MXA?.[m === 'studiofemale' ? 'ch21' : m === RESIDENT_MODEL ? 'ch12' : m];");
  code = replace(code, "if(n.name==='Ch12_Eyes'){", "if(n.name==='Ch12_Eyes' || n.name==='Ch21_Eyes'){");
  code = replace(code, "if (m==='ch12' && graphics.ao) {\n    const mesh=obj.getObjectByName('Ch12_Shoes');",
    "if ((m==='ch12' || m==='studiofemale') && graphics.ao) {\n    const mesh=obj.getObjectByName(m==='studiofemale' ? 'Ch21_Shoes' : 'Ch12_Shoes');");
  code = replace(code, 'const lm = AV_LOOK[avLook(ACC.pf)][0];', `const lm = '${model}';`);
  code = replace(code,
    'if (noSit && RP && RP.hip) W.av.root.position.set(RP.hip[0] - I.cz * I.S, RP.hip[1] - I.hipY * I.S, 0);',
    `if (noSit && RP && RP.hip) {
      const studioSeat = W.av.model === '${model}' ? (${JSON.stringify(seatOffsets)})[W.mode] || 0 : 0;
      W.av.root.position.set(RP.hip[0] - I.cz * I.S, RP.hip[1] - I.hipY * I.S + studioSeat, 0);
    }`);
  code = replace(code, 'const pf = { ...AV_DEFAULT, ...(localProfile() || {}), ...(fromUser || {}) };',
    "const pf = { ...AV_DEFAULT, ...(localProfile() || {}), ...(fromUser || {}), look: 'shirtf', wear: 'own', top: -1, bot: -1, skin: -1, hairc: -1 };\n  delete pf.topC; delete pf.botC; delete pf.skinC;");
  return code;
}
