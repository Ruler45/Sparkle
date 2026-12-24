// Curated original production profiles. Existing IDs remain stable; administrators may override them.
const profile = (id, name, summary, sections) => ({
  id, name, summary, instructions: sections.join('\n\n'),
})

export const animeVisualHandbooks = [
  profile('anime-luminous-cinema', 'Luminous Cinematic Anime', 'Premium contemporary anime: precise cel art, luminous photography and grounded emotional detail.', [
    'RENDERING: Original high-end 2D Japanese anime aesthetic. Fine confident ink contours, controlled line-weight hierarchy, two-to-three tone cel shading, accurate anatomy, expressive but restrained facial proportions. Keep graphic silhouettes readable; no plastic 3D or photorealistic skin.',
    'LIGHT & COLOR: Motivated key light, delicate rim lighting, cool shadow colors against warm highlights, selective bloom on luminous sources only. Use layered painted backgrounds, atmospheric perspective and subtle foreground parallax. Preserve a coherent palette across camera angles.',
    'IDENTITY: Lock character facial geometry, hair silhouette, costume colors, material motifs and prop scale to provided base references. For derivatives, change only the requested state; keep all unaffected details.',
    'SHOT APPLICATION: Render reference sheets neutrally according to their required layout; save theatrical lighting for locations and actual scene frames. In motion preserve contour stability and eye/hand anatomy, use intentional drawn effects rather than uncontrolled blur.',
    'QUALITY GATE: No unrequested text, logos, watermarks, duplicate characters, inconsistent outfits, warped faces, flickering backgrounds or random lens artifacts. Exact scripted UI/text must remain legible and separate from decorative effects.',
  ]),
  profile('anime-shonen-impact', 'Shonen Impact — Dark Fantasy', 'Strong silhouette, precise ink, hard chiaroscuro and staged magical effects for high-energy fantasy.', [
    'RENDERING: Original premium action anime; decisive tapered strokes, graphic cel shadows, sculpted facial planes and controlled expression. Detailed painted ruins and layered depth; readable hand poses and full silhouette.',
    'LIGHT & COLOR: Deep indigo and charcoal shadows, dramatic warm edge light, selective saturated accents for each power. Magical effects have defined origins, directional movement, contact illumination and controlled particle density. Preserve exposure and local color rather than drowning frames in glow.',
    'IDENTITY: Lock costume, face, hair and relative height to references. Keep established injury, dust and prop damage consistent until script changes them. Keep asset sheets neutral; no effects or incidental action unless specifically named.',
    'SHOT APPLICATION: Keep silhouettes distinct in motion; crisp anticipation/impact/recovery poses, graphic speed accents only along motion, intentional hold frames. Keep environmental geometry anchored and preserve readable negative space around key action.',
    'QUALITY GATE: No compositing noise, overexposure, duplicate limbs, off-model faces, costume drift, arbitrary text or unintended symbols. Preserve exact story-required overlays and their visual hierarchy.',
  ]),
  profile('anime-micro-episode', 'Micro-Episode Anime — Clean & Readable', 'Short-form cinematic 2D anime with instantly readable characters, compact environments and controlled color.', [
    'RENDERING: Clean modern 2D cel animation; bold readable profiles, subtle line variation, deliberate facial acting and simple graphic shadow shapes, high clarity at mobile and 480p playback.',
    'LIGHT & COLOR: One dominant palette per scene, a single motivated key and a clear highlight accent. Use two to three spatial layers, uncluttered framing and focal contrast rather than detail everywhere.',
    'IDENTITY: Match approved face, hair, wardrobe, prop and location references throughout. Keep neutral sheet layouts intact. Derivative changes must be additive and specific, not redesigns.',
    'SHOT APPLICATION: Compose for the chosen aspect ratio, with action and eyes in safe areas; keep the focal subject legible even at thumbnail size. Preserve scene geography, avoid abrupt grading changes. Use stylized FX only where story motivates them.',
    'QUALITY GATE: No unmotivated clutter, excessive bloom, jitter, illegible effects, duplicate people or invented graphics. Preserve exact story-required text and leave space for finishing overlays.',
  ]),
  profile('anime-emotional-twilight', 'Anime Emotional Twilight', 'Delicate cel animation, warm backlights and painterly environments for intimate supernatural drama.', [
    'RENDERING: Original refined 2D anime character designs with gentle precise lines, layered cel tones, proportionally consistent faces and expressive eyes. Detailed architecture and painterly skies with soft atmospheric depth.',
    'LIGHT & COLOR: Warm amber against cool violet-blue, gentle directional highlights, controlled halation and realistic atmospheric perspective. Let color changes carry emotional progression only when the environment motivates them.',
    'IDENTITY: Preserve character, costume, accessory and location match across cuts. Reference sheets stay uniformly lit on their prescribed neutral background.',
    'SHOT APPLICATION: Intimate scene frames favor clear eyes, small gestures, readable silhouettes and selective focus. Use restrained movement effects; keep hands and expressions stable during dialogue.',
    'QUALITY GATE: No photorealism, synthetic plastic shading, visual noise, identity drift, watermarks or unnecessary text. Honor all exact scripted markings and overlays.',
  ]),
]

export const animeDirectorHandbooks = [
  profile('shonen-cinematic-direction', 'Modern Shonen — Cinematic Director', 'Character-first action, precise screen geography, anticipation and payoff.', [
    'STORY & EMOTION: Treat the supplied script as immutable narrative fact; preserve all dialogue, causality and reveals. Establish the protagonist’s goal, obstacle and emotional cost before spectacle. Build tension through contrast, not constant intensity.',
    'COVERAGE: Establish the arena and character positions, then move deliberately from medium to close framing as stakes rise. Use motivated low/high angles, clear eyelines and reaction inserts. Preserve the 180-degree axis, prop hands, wardrobe and physical state unless an on-screen crossing motivates a change.',
    'ACTION: Choreograph readable anticipation, action, contact and recovery in that order. Favor purposeful tracking, selective graphic impact frames and a brief hold on the consequence. Do not stack conflicting camera moves or teleport characters between shots.',
    'PACING: Allocate dialogue and actions within the supplied runtime; use an intentional rhythm of short action beats and longer emotional beats. Respect model segment limits; budget each shot without inventing extra seconds. Cut on action or reaction, not randomly.',
    'SOUND & CONTINUITY: Specify dialogue timing, silence, environmental sound and event-motivated effects only when compatible with output settings. Keep the story’s important system messages exact. Check each handoff for matching positions, light, direction and state.',
  ]),
  profile('shonen-micro-cliffhanger', 'Shonen Micro-Episode — Hook to Cliffhanger', '30–90 second serialized anime: immediate hook, focused escalation, decisive payoff and ending question.', [
    'STORY & STRUCTURE: Preserve the script’s exact events, dialogue, character intent and required timing. Use the first 5–10% for an immediate visual/narrative question, the next 20–30% for orientation, the middle for escalation, and the ending for payoff plus an unresolved question only if supported by the script. For shorter scripts compress the structure rather than inventing scenes.',
    'COVERAGE: Establish one readable spatial baseline per location, then prioritize a small set of high-information shots. Close-ups on reactions, hands or meaningful objects should earn their screen time. Avoid repetitive angle changes or establishing shots.',
    'PACING: Favor purposeful 2–6 second beats, adjusted for line delivery, action complexity and model limits; preserve a readable hold on essential text or emotional reveals. For a 30/60/90s target, the total timed shots must match target runtime when provided.',
    'TRANSITIONS: Use motivated hard cuts, match cuts or sound bridges. Keep action direction, eye-lines, prop location and character state stable. End with a clean decisive cut or title card only if in source.',
    'SOUND & QUALITY: Prioritize dialogue clarity and meaningful silence; no invented lines, unnecessary recap or arbitrary montage. Validate that every essential beat is covered and that no shot needs incompatible simultaneous actions.',
  ]),
  profile('shonen-duel-direction', 'Shonen Duel — Tactical Action', 'Short combat and power-reveal sequences with stable choreography and dramatic reaction timing.', [
    'STORY: Follow the supplied action order, participants, power rules and outcome; do not invent attacks, injuries or abilities. Establish the dramatic stakes and who has advantage before escalating.',
    'BLOCKING: Use one establishing shot with legible positions and movement paths. Lock opposing screen directions, staging, hand occupancy, distance and relative scale; maintain object states and the established terrain.',
    'ACTION: Stage one readable primary motion per short shot: anticipate, execute, contact, react. Use silhouette, directional speed accent and selective impact pause; show the physical consequence before introducing another move. Do not hide continuity gaps behind flashes.',
    'CAMERA & TIMING: Use wide coverage for spatial clarity, medium tracking for movement and close reaction for decision. Reserve aggressive camera shifts for motivated turning points. Allocate precise durations within script and model constraints; allow time for power displays and readable lines.',
    'SOUND & REVIEW: Use only story-motivated effects and ambient sound when enabled, with deliberate quiet where the script calls for it. Audit continuity, impact follow-through, dialogue and exact overlay text before grouping into renderable clips.',
  ]),
  profile('anime-intimate-direction', 'Anime Drama — Emotional Micro-Story', 'Quiet character beats, visual subtext, motivated intimate framing and reveal timing.', [
    'STORY: Preserve source beats, dialogue and character intent. Identify the emotional shift of each scene and use the minimum coverage that makes it legible. Do not add exposition or melodrama not supported by source.',
    'CAMERA: Begin with a two-shot or spatial anchor, then use eye-level medium, close and reaction frames. Let actor blocking and gaze motivate gentle push-ins; use meaningful object inserts or negative space to reveal subtext.',
    'PACING: Hold reactions long enough to read and leave pauses between important lines. Alternate intimate coverage with environmental relief; in 30–90 second episodes keep every shot tied to a story function.',
    'CONTINUITY: Keep eyelines, axis, clothing, hand positions, props and lighting coherent through cuts. Respect scene time and exact script overlay text.',
    'SOUND & QUALITY: Favor natural room tone and restrained event sounds when output settings permit. Preserve the contrast between dialogue, silence and the last emotional beat. Verify timed lines and continuity before the storyboard is locked.',
  ]),
]
