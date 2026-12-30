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
