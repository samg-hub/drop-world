# Drop World — 100 Improvements (growth wave, 2026-12-31)

Exactly 100 distinct, implemented improvements, grouped by module. Each item is in the shipped game/site; verify with the live link and the files named per group. Companion: [IDEAS.md](IDEAS.md) (50 ideas).

## Installable PWA (web/manifest.webmanifest, web/sw.js, web/icons/)

1. Installable PWA manifest (name, short name, id, scope, start URL)
2. Standalone/fullscreen display override with portrait orientation
3. Procedural 192px app icon
4. Procedural 512px app icon
5. Maskable 512px icon inside the safe zone
6. Apple touch icon (180px) for iOS home screen
7. Favicon set (32/192/512)
8. Manifest screenshots with labels for the install sheet
9. App shortcut: Play
10. App shortcut: Daily Challenge
11. Service worker precaches the full app shell (HTML, wasm, all GL modules, icons)
12. Versioned caches with old-cache purge on activate
13. Cache-first same-origin fetching with runtime cache fill
14. Offline navigation fallback to the cached game
15. Service-worker update detection event (dw:update-available)
16. Install-prompt capture with in-game Install button and installed-state detection
17. Per-platform Add-to-Home-Screen instructions when no prompt exists

## Sharing & viral loop (web/gl/share.js)

18. Share button with unbeaten-challenge badge and finish pulse
19. Web Share API result sharing with clipboard fallback
20. Copy clean game link
21. Copy challenge link encoding your best time (?challenge=SECONDS)
22. Procedural 1200x630 share-card image download
23. Share-card image via Web Share files where supported
24. Share on X intent
25. Share on WhatsApp intent
26. Share on Telegram intent
27. Incoming challenge banner with target time
28. Finish comparison: beat the challenge by exactly N seconds
29. Daily share text with streak flame
30. Copyable short share code (DW-XXXX-XX) with checksum
31. Live Best / Last / Medal summary in the share sheet

## Meta, retention & progression (web/gl/meta.js)

32. Top-right menu with 8 tabs (Play, Badges, Skins, Stats, Times, Daily, Help, Settings)
33. Auto-pause when the menu opens, resume on close
34. World map with 6 zones and reached / best / here states
35. 12 named achievements with progress counters
36. Achievement unlock toasts
37. 8 unlockable droplet skins
38. Skin application persisted across visits
39. Stats tab: runs, finishes, finish rate, best time
40. Stats: total dew, best dew run, respawns, play days
41. Local top-10 leaderboard with medals and dates
42. Run timing excluding paused intervals
43. Date-seeded daily challenge (target time + dew goal)
44. Daily streak counter with missed-day reset
45. Daily-unfinished badge dot on the menu button
46. First-visit 3-step tutorial overlay
47. Tutorial replay from Help/Settings
48. Controls help tab with survival tips
49. Reset progress with two-step confirm
50. Sound toggle inside Settings

## Accessibility, input & settings (web/gl/access.js)

51. Settings drawer with focus management and ARIA
52. Quality tiers: Auto / High / Balanced / Battery saver (caps render tier)
53. Colour-vision mode: protanopia filter
54. Colour-vision mode: deuteranopia filter
55. Colour-vision mode: tritanopia filter
56. High-contrast mode
57. Reduced-motion mode (respects OS preference)
58. Larger HUD text mode
59. Haptics on finish, checkpoint, respawn (toggleable)
60. Gamepad support: stick + D-pad movement, A/B jump, Start pause, Back restart
61. Gamepad connected toast and status line
62. Keyboard shortcuts help overlay (H) and F fullscreen
63. Wake lock during play so the screen stays on
64. FPS mini-meter toggle
65. Sensitivity slider (drives gamepad dead zone, stored)
66. Settings persistence with reset-to-defaults

## Delight, secrets & goals (web/gl/extras.js)

67. Photo mode hiding all DOM UI
68. Screenshot capture download (PNG)
69. Confetti celebration on finish (reduced-motion safe)
70. Zone intro toasts with a tip per zone
71. Rotating tips ticker on the intro screen
72. 5 hidden secret spots off the river line
73. Secret collection panel (found vs ???)
74. Encouragement toasts at respawn milestones
75. Daily session goals card (finish / 20 dew / beat par)
76. Konami-style rainbow droplet easter egg
77. Time-of-day greeting and version/credits footer on the intro

## Discovery, SEO & host polish (web/index.html)

78. Open Graph card with hero image and alt text
79. Twitter/X summary-large-image card
80. JSON-LD VideoGame + WebSite structured data
81. Canonical URL, robots meta, keywords, author
82. robots.txt pointing to the sitemap
83. sitemap.xml with image entries
84. Wasm preload hint for faster first frame
85. Growth state hook (window.__dwState + dw:state/dw:finish events) for modules

## Water current (main.blood, web/gl/water.js)

86. River current carries the droplet downstream by itself
87. Steering across the flow; boost downstream / fight upstream at reduced power
88. Faster current in rapids, slower in calm pools
89. Bobbing and wake while riding the surface
90. Flow streaks/foam showing current direction
91. Moisture refill while in water
92. Splash on water entry
93. Smooth glide-and-merge into the sea

## Docs & quality gates (docs/, README)

94. docs/IDEAS.md: exactly 50 growth ideas with effort/impact tags
95. docs/IMPROVEMENTS.md: this countable 100-item list
96. README install + share + daily-challenge instructions
97. Zero-Persian scan gate for the global English build
98. Blood test suite green incl. automated playthrough
99. Headless desktop + mobile screenshot verification
100. Live deploy + GitHub push verification (page, wasm, manifest, service worker, commit)

# Wave 2 — 50 more improvements (101-150, 2026-12-31)

Plus the headline fix Amir asked for: the river current is roughly 80%
faster (plain 2.3 -> 4.2, desert 2.7 -> 4.8, forest 3.1 -> 5.6, hills
rapids 4.3 -> 7.4, beach 3.6 -> 6.2 m/s, sea mouth surge to 9.2 m/s,
paddle authority 45% -> 65%, in-water speed cap 8.0 -> 11.5 m/s).
Checkpoint pools stay forgiving. Race par/medals unchanged: land sections
still dominate a full run, so the clock stays honest.

## Water & weather feel (web/gl/water.js, web/gl/weather.js)

101. Ambient flow rendered at true m/s from the Blood zone table, even seen from the bank
102. Cross-channel shear: deep core races, bank edges lag
103. Whitecaps fade in above 6 m/s (rapids and mouth only)
104. Bow wave and V-wake arms that lengthen/narrow with speed
105. Rooster-tail spray beads behind the droplet above 4.8 m/s
106. Droplet stretch/wobble keeps growing up to the 11.5 m/s ceiling
107. Apparent-wind rush streaks past 5 m/s droplet speed
108. Rain rings advected downstream and stretched by the current
109. Wet-lens rain droplets sliding down the overlay
110. Sea-mouth spray mist drifting out to sea

## Race depth, HUD & feedback (web/gl/hud.js, web/gl/race.js, web/gl/feedback.js)

111. Flow/speed gauge pill with 5-chevron current meter (FLOW / CURRENT / RAPIDS)
112. Moisture dry-out ETA on the bar (DRY ~42S / +REFILL)
113. Compass objective distance tag in metres
114. Next-split live chip with delta vs par pace
115. Ghost closing-rate trend (m/s gaining/losing)
116. Split-history pips on the progress strip
117. PB split comparison on the split banner
118. Radial current speed streaks at the screen edge
119. Obstacle near-miss amber corner brackets
120. Flow-aware audio mix that rises with current speed

## Meta & retention (web/gl/meta.js)

121. XP, levels and 10 droplet titles with progress bar
122. Weekly challenge with rotating objective and +150 XP
123. Run journal: last 20 journeys with S/A/B/C/D grades
124. Form guide: last-5 average, trend, consistency, PB deltas
125. Zone mastery stars and visit counts on the world map
126. Editable droplet name used in greetings and toasts
127. Target-time pledge with hit counter
128. 28-day activity calendar heatmap
129. Lifetime playtime and average finish in Stats
130. Progress export/import via copyable save code

## Share, install & delight (web/gl/share.js, web/gl/extras.js)

131. Paste-a-code challenge decoder with checksum validation
132. Tiered challenge difficulty: Gentle / Even / Spicy
133. Copy Markdown result snippet for Discord/forums
134. Share by email intent
135. Offline-readiness indicator in the share sheet
136. Photo-mode filters: Original / Vivid / Golden / Mono
137. Captioned souvenir screenshots with zone, time and date
138. Flawless-zone praise toast
139. Halfway split vs par pace toast
140. Daily droplet fortune on the intro card

## Accessibility, performance & living detail (web/gl/access.js, web/gl/life.js)

141. Screen-reader announcer for zones, checkpoints, dew, finish
142. Left-handed layout toggle
143. Reduce-flashing photosensitivity mode
144. Larger touch targets independent of HUD text size
145. Low-battery guard capping Auto quality at <=20% unplugged
146. Dragonflies patrolling the banks
147. Lily pads with lotus blooms at the calm water edge
148. Grass/reeds/flowers bend as the droplet brushes past
149. Butterflies perch on flowers with folded wings
150. Synchronized firefly waves travelling through the forest
