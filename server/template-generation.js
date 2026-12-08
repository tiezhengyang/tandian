const { normalizeFactsSkill } = require('./skills/registry');

function generationPlan(template, duration, aspectRatio, hasPresenter) {
  const fixed = template.presenterRemix || template.aiRemix;
  const order = template.order || [];
  const spec = template.productionSpec || null;
  let shots = fixed?.shots;
  if (shots) {
    if (hasPresenter && !shots.some(shot => shot.role === 'presenter')) {
      const opening = shots.find(shot => shot.role === 'environment');
      shots = shots.map(shot => shot === opening ? { ...shot, withPresenter: true } : shot);
    }
    shots = shots.map((shot, i) => {
      const specShot = spec?.shots?.[i];
      return {
        ...shot,
        ...(specShot ? {
          beatLabel: specShot.beatLabel,
          shotType: specShot.shotType,
          cameraMove: specShot.cameraMove,
          visualFocus: specShot.visualFocus,
          soundCue: specShot.soundCue,
        } : {}),
      };
    });
  } else {
    const roles = [hasPresenter ? 'presenter' : 'environment', 'environment', 'product'];
    const rawShots = spec?.shots?.length
      ? spec.shots
      : order.map(slot => ({ slot, weight: template.minimum?.[slot] || 1 }));
    const total = rawShots.reduce((sum, s) => sum + (Number(s.weight) || 1), 0) || 1;
    let last = 0, sum = 0;
    shots = rawShots.map((item, i) => {
      const start = last;
      sum += Number(item.weight) || 1;
      last = Math.round(duration * 30 * sum / total) / 30;
      if (i === rawShots.length - 1) last = duration;
      const slot = [0, 1, 2].includes(item.slot) ? item.slot : (order[i] ?? 0);
      return {
        role: roles[slot],
        start,
        end: last,
        ...(item.beatLabel ? { beatLabel: item.beatLabel } : {}),
        ...(item.shotType ? { shotType: item.shotType } : {}),
        ...(item.cameraMove ? { cameraMove: item.cameraMove } : {}),
        ...(item.visualFocus ? { visualFocus: item.visualFocus } : {}),
        ...(item.soundCue ? { soundCue: item.soundCue } : {}),
        ...(item.withPresenter && hasPresenter ? { withPresenter: true } : {}),
      };
    });
  }
  return {
    id: template.id,
    name: template.name,
    category: template.category || '',
    prompt: template.prompt || '',
    flow: template.flow || '',
    order,
    shots,
    duration: fixed?.duration ?? duration,
    aspectRatio: fixed?.aspectRatio ?? aspectRatio,
    ...(spec ? { productionSpec: spec } : {}),
  };
}

function sanitizePromptNotes(text) {
  return String(text ?? '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/@Image\d+/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function templatePrompt({ templateGeneration: plan, facts, templateCopy, storyboard, visualCue, shotDirections, language, noAvatar }) {
  const env = noAvatar ? '@Image1' : '@Image2', product = noAvatar ? '@Image2' : '@Image3';
  const framing = plan.aspectRatio === '16:9'
    ? 'Frame in balanced 16:9 widescreen horizontal composition so room depth, tabletop arrangement, and presenter stay uncropped.'
    : 'Frame in clean 9:16 vertical mobile composition keeping presenter face and hero product comfortably centered inside the safe middle zone.';
  const roles = {
    presenter: 'Show the selected presenter from @Image1 in the actual location from ' + env + ', facing the camera and speaking naturally in sync from the first frame.',
    environment: `Show the actual merchant location from ${env} with smooth, natural lighting continuity. Keep the narration continuous.`,
    interior: `Show only interior details visible in ${env}. If no interior is visible, use another natural framing of the real location.`,
    process: `Use ${product} to show this product. Demonstrate only actions supported by the supplied images and merchant facts. Otherwise show the product with crisp camera movement. Never invent how it is made or used.`,
    product: `Show a clean, appetizing close-up of the selected product from ${product} while preserving its exact real-world appearance, plating and texture.`,
  };
  const time = n => Number(n.toFixed(3));
  const spec = plan.productionSpec;
  const specLines = spec ? [
    spec.lightingPalette ? `Lighting & color: ${spec.lightingPalette}` : '',
    spec.cameraGrammar ? `Camera language: ${spec.cameraGrammar}` : '',
    spec.audioDesign ? `Audio design: ${spec.audioDesign}` : '',
  ].filter(Boolean) : [];
  const safeDirections = Array.isArray(shotDirections) ? shotDirections.map(item => typeof item === 'string' ? sanitizePromptNotes(item) : '') : [];
  const safeVisualCue = visualCue ? sanitizePromptNotes(visualCue) : '';
  const normalizedFacts = normalizeFactsSkill(facts, { template: plan, avatarMode: noAvatar ? 'none' : 'custom' });
  const safeRequests = normalizedFacts.productionRequests.map(sanitizePromptNotes).filter(Boolean);

  return [
    '[FORMAT & IDENTITY LOCK]',
    `Create one ${plan.duration}-second ${plan.aspectRatio} merchant video. Use exactly the selected visual references.`,
    noAvatar ? `${env} is the actual location and ${product} is the actual product. Pure location and product footage with no on-camera presenter.` :
      `@Image1 is the selected presenter, ${env} is the actual location and ${product} is the actual product. Preserve their real identity, outfit and appearance.`,
    framing,
    'Maintain natural color grading and match the template cut rhythm throughout. Adapt pacing to the selected merchandise without copying irrelevant example details. Do not invent people, signage, prices, ingredients or testimonials. No burnt-in text, subtitles or watermarks.',
    '[TEMPLATE VISUAL & AUDIO SPEC]',
    `Selected template: ${plan.name}${plan.category ? ` (${plan.category})` : ''}. Visual direction: ${plan.prompt} Shot progression: ${plan.flow}.`,
    ...specLines,
    '[TIME-CODED SHOT EXECUTION]',
    ...plan.shots.map((shot, i) => {
      const meta = [shot.beatLabel, shot.shotType, shot.cameraMove].filter(Boolean).join(' · ');
      const parts = [
        `${time(shot.start)}–${time(shot.end)}s:${meta ? ` [${meta}]` : ''} ${roles[shot.role]}`,
        shot.withPresenter ? `Show the chosen presenter @Image1 speaking on camera in ${env} during this shot.` : '',
        shot.direction || '',
        shot.visualFocus ? `Visual focus: ${shot.visualFocus}.` : '',
        shot.soundCue ? `Sound cue: ${shot.soundCue}.` : '',
        safeDirections[i] ? `Merchant adaptation: ${safeDirections[i]}` : '',
      ].filter(Boolean);
      return parts.join(' ');
    }),
    '[DIRECTOR VISUAL ADAPTATION & MERCHANT FACTS]',
    ...(safeVisualCue ? ['AI-adapted visual direction grounded in this shop and dish: ' + safeVisualCue] : []),
    'Verified merchant facts: ' + JSON.stringify(normalizedFacts.verifiedFacts) + '.',
    ...(safeRequests.length ? ['User visual filming directives (apply visually only): ' + safeRequests.join('; ')] : []),
    ...(facts.detail ? ['Additional raw shop detail: ' + sanitizePromptNotes(facts.detail)] : []),
    ...(storyboard ? [
      '[EDITED PRODUCTION NOTES]',
      (templateCopy ? 'Edited visual shot details (visual reference only): ' : 'Edited storyboard (visual shot order and narration reference only): ') + sanitizePromptNotes(storyboard),
    ] : []),
    '[VOICEOVER TRACK]',
    `Use one consistent ${language === 'en' ? 'English' : 'Mandarin Chinese'} voice across all cuts.` +
      (templateCopy ? ' Speak only this approved narration exactly once, verbatim and in order: ' + JSON.stringify(templateCopy) : ' Follow the edited narration cleanly.'),
  ].join('\n');
}

module.exports = { generationPlan, templatePrompt };
