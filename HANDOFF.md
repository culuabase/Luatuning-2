# LửaTuning — Project Handoff Guide (Continue from GitHub)

- **Product Name:** LửaTuning (Next-gen Vocal Pitch Editor, AI Tuning & Cubase ARA 2 Plugin)
- **Current Version: `v1.9.1`**
- **Last Updated: `2026-12-22`**
- **Primary Language:** Vietnamese UI with standard pro-audio English terms (`Pitch`, `Formant`, `Vibrato`, `Drift`, `Sibilance`, `Cents`, `Scale`, `ARA 2`, `VST3`).

> **Hướng dẫn cho tài khoản AI / Developer mới:** Khi người dùng gửi link GitHub của repo này, hãy đọc toàn bộ file `HANDOFF.md` này trước khi sửa code để tiếp tục đúng kiến trúc và phiên bản hiện tại — **không xây lại từ đầu**.

---

## 1. Quick Start Prompt (Dành cho người dùng copy sang tài khoản khác)

```text
Đọc file HANDOFF.md trong repository GitHub này trước. Đây là dự án LửaTuning (phiên bản hiện tại ghi trong file VERSION). Giữ nguyên toàn bộ Audio Engine, giao diện Vovious-style, hệ thống tự tăng phiên bản và workflow VST3/ARA 2 đã hoàn thiện, sau đó tiếp tục phát triển tính năng: [mô tả tính năng bạn muốn thêm].
```

---

## 2. Current Architecture & File Map

### Web Studio (React 19 + Vite 8 + Tailwind v4 + Express + TypeScript)
- `server.ts` — Full-stack Express server mounting Vite dev middleware and exposing **`POST /api/ai-tune`** using `@google/genai` (`ai.interactions.create`, model `gemini-helium`, structured JSON `response_format`, server-only `GEMINI_API_KEY`).
- `VERSION` & `src/config/version.json` & `src/config/version.ts` — Single source of truth for semantic version (`v1.5.0`) + persisted export build counter (`localStorage`) so every exported **WAV**, **MIDI**, and **VST3 ZIP** auto-increments (`LuaTuning-v1.5.0-b001-...`).
- `src/types/vocal.ts` — Core types (`VocalNote`, `PitchPoint`, `ScaleConfig`, `MainVoiceSettings`, `CycleRange`, `TimeDisplayMode`, `GridDivision`, `DoubleClickSnapMode`, `HarmonyInterval`, `HarmonyVoice`, `HarmonySettings`, `EditorTool`, `AITuningResult`).
- `src/audio/midiParser.ts` — Standard MIDI file parser & exporter (`parseMidiFile()`, `findReferenceMidiForNote()`, `encodeNotesToMidiBlob()`) for MIDI reference melody snapping and vocal-to-MIDI export.
- `src/audio/musicTheory.ts` — Scales, ranked Krumhansl + in-scale coverage detector (`detectTopScales()`), `midiToVoviousColor()` pitch-spectrum mapper, configurable `refA4`, `computeMacroTargetNotes()`, diatonic harmony generator (`computeHarmonyMidi()`), and default harmony presets (`createDefaultHarmonyVoices()`).
- `src/audio/vocalSynth.ts` — 4 realistic multi-formant sung vocal demo stems generated via `OfflineAudioContext` (`Pop Lead`, `R&B Soul`, `Melodic Trap`, `Acoustic Tenor`).
- `src/audio/pitchDetector.ts` — Enhanced high-resolution YIN pitch detector (`frameSize = 1536`, `hopSize = 256` ~5.8ms), DC offset removal, continuity-biased octave-error rejection, median despiking, configurable `refA4`, `splitVocalNote()`, and `mergeVocalNotes()` (Glue).
- `src/audio/psolaEngine.ts` — Pure-TypeScript dual-path Hann-windowed TD-PSOLA pitch shifter with touching-note crossfades, per-note and global `Main Voice` pitch/formant shifts, sibilance bypass, soft limiter, **multi-voice stereo Harmony & Voice Doubling** (diatonic 3rd/5th/Octave/Doubler with Haas delay, detune, pan, formant offset), beat mixing on export, and mono/stereo 16-bit PCM WAV encoder.
- `src/audio/auditionSynth.ts` — Reference tone auditioning honoring `refA4` when clicking piano keys or dragging notes.
- `src/components/TopBar.tsx` — Compact matte charcoal header (`LửaTuning` · `Chỉnh sửa / AI Tuning / Cubase & ARA` · `Xuất WAV`).
- `src/components/TransportBar.tsx` — Vovious-matched top toolbar: Stop/Rewind/Play/FF/Loop cluster, `Mode`, `View` (blob/curve toggles), `Notes` (`±` label toggle), `Edit` (`Original`/`Tuned` bypass, **A/B snapshots**), stem selector, Vocal import, **Backing Beat import**, mic recording, Undo/Redo, triangle-wedge volume slider, and Inspector collapse toggle.
- `src/components/AutoPitchDialog.tsx` — Floating non-destructive Automatic Pitch Correction dialog with live preview, `Notes`/`Amount`/`Min Note Length`, `Snap to Scale`, and **MIDI Reference** melody snapping.
- `src/components/PitchCanvas.tsx` — **Vovious-matched high-DPI interactive piano-roll editor** with matte grid (`UI Brightness`), Cycle/Loop bar, ghost waveform, MIDI reference guide lanes, **dashed Harmony/Doubler guide ribbons**, pitch-mapped blue → violet → magenta → crimson blobs, continuous white pitch curve, zoom sliders, bottom **Minimap / Overview Navigator**, and quick-edit floating bar (`Khóa Scale`, `Phẳng Drift`, `Formant ±`, `Gộp nốt (G)`, `Căn nhịp (Q)`, `Gốc`).
- `src/components/InspectorPanel.tsx` — Vovious-matched right inspector: `Time`, `Pitch` (`Reference (A4)`, `Show Detected Scales`, `Show Scale Colors`, `Snap To Semitones`, `Double Click Snap`), `Main Voice` (`Pitch`, `Formants`, `Volume`, `Pan`), `UI Brightness`, `Preview-Sound`, `Auto-Cycle`, **`Selected Note`** fine editor (`Formant`, `Transition`, `Note Gain`, `Gộp`, `Reset`), **`Beat Volume`** & export mix toggle, collapsible **`Harmony & Doubler`** (`3rd + 5th`, `Doubler`, `Octave`, per-voice interval/vol/pan/formant), collapsible **`Quick Tune`**, and `Xuất MIDI`.
- `src/components/AITuningView.tsx` — Gemini AI Vocal Producer interface calling `/api/ai-tune` with note-by-note diff table, preview on grid, and one-click apply.
- `src/components/CubaseAraView.tsx` — Interactive Audio Engine signal flow, C++20 source viewer, complete 14-file versioned `.zip` export (`LuaTuning-VST3-ARA2-vX.Y.Z-bNNN.zip`) synced with APVTS controls, and Windows (x64) Cubase integration steps.
- `src/data/vstTemplates.ts` — Complete 14-file C++20 / JUCE 8.0.4 (with APVTS interactive controls) / ARA SDK 2.2.0 / `windows-2022` GitHub Actions project bundle generator.

### Native Cubase VST3 + ARA 2 Project (`/vst3-ara2/`)
- `vst3-ara2/CMakeLists.txt` — JUCE 8.0.4 + Celemony `ARA_SDK` `releases/2.2.0` CMake config (`PRODUCT_NAME "LuaTuning"`, `IS_ARA_EFFECT TRUE`, `ARA_ANALYSIS_TYPES kARAContentTypeNotes`, MSVC `/utf-8`).
- `vst3-ara2/Source/PluginProcessor.h/.cpp` — `AudioProcessor` + `AudioProcessorARAExtension` with **`AudioProcessorValueTreeState` (APVTS)** parameters (`pitch_shift`, `formant_shift`, `correction`, `drift_smooth`, `transition_ms`, `vibrato_keep`, `formant_lock`, `bypass`), `prepareToPlayForARA` / `releaseResourcesForARA` / `processBlockForARA` delegation, live `bypass` sync, lock-free audio thread reads, and XML state persistence (`getStateInformation` / `setStateInformation`).
- `vst3-ara2/Source/PluginEditor.h/.cpp` — Responsive Vovious-matched native JUCE 8 editor with custom **`VoviousLookAndFeel`**, **sculpted organic pitch-warped note blobs**, soft filled polygon ghost waveform, gapped white pitch curve with dark backing stroke and **live `Drift Smooth`/`Vibrato Keep` flattening**, percentile MIDI auto-zoom, default zoomed-in timeline (`3.5–5.5s`) + `Fit` button, **25Hz live Cubase playhead sync + auto-follow**, selected-note `Δst` badge, debounced live `reRenderSource()` for all 6 APVTS sliders, Vovious gray-waveform minimap with playhead marker, and responsive Lower Zone inspector.
- `vst3-ara2/Source/ARADocumentController.h/.cpp` — Zero-copy `ARAAudioSourceReader` (45s cap), immutable `drySamples` + lock-free-safe `SpinLock`-guarded `RenderSnapshot` buffer swap, custom **`VoxeraARAPlaybackRenderer`**, **`.cpr` note-edit persistence** (`doStoreObjectsToStream` / `doRestoreObjectsFromStream` with `"LTU1"` schema + `pendingEdits_` queue), 600-bucket `waveformPeaks`, high-res `PitchDetector(sr, 1536, 256)`, and `createARAFactory()`.
- `vst3-ara2/Source/AudioEngine/PitchDetector.h/.cpp` — Native C++20 enhanced YIN hybrid F0 analyzer matching Web Studio (`pitchDetector.ts`): DC offset removal, dynamic RMS gate, continuity-biased octave-error rejection, 3-point median despike + Gaussian smoothing, running-median segmentation, and `>=72ms` / RMS energy filter to suppress stray breath/pickup slivers.
- `vst3-ara2/Source/AudioEngine/PSOLAShifter.h/.cpp` — Native C++20 Dual-Path TD-PSOLA + Formant Tilt shifter with **contour-aware `Drift Smooth`, `Vibrato Keep`, raised-cosine `Transition` glides between touching notes, and continuous grain phase** (bit-transparent dry pass-through when unedited).
- `vst3-ara2/Source/AudioEngine/VocalPresetConfig.h` — Auto-synced plugin version, key/scale, BPM, and default macro parameters.

### Automation & Auto-Versioning
- `scripts/bump-version.mjs` — Updates `VERSION`, `package.json`, `src/config/version.json`, `vst3-ara2/CMakeLists.txt`, `vst3-ara2/Source/AudioEngine/VocalPresetConfig.h`, and `HANDOFF.md` in one atomic command (`node scripts/bump-version.mjs patch|minor|major`).
- `.github/workflows/build-web.yml` — Typechecks and builds the web app on push/PR.
- `.github/workflows/build-vst3.yml` — Automatically clones JUCE 8.0.4 + Celemony `ARA_SDK` (`releases/2.2.0`), builds Release **Windows (x64)** `LuaTuning.vst3`, and uploads versioned artifacts (`LuaTuning-VST3-ARA2-vX.Y.Z-Windows`).
- `.github/workflows/auto-version.yml` — Push-triggered patch version bumper (commits `[skip ci]` + creates `vX.Y.Z` tag so every push increments cleanly).

---

## 3. Rules & Important Constraints

1. **Gemini API Key Security:** Never import `@google/genai` in client code. Always keep Gemini calls inside `server.ts` using `process.env.GEMINI_API_KEY` and `ai.interactions.create()`.
2. **Versioning Discipline:** Never hardcode version strings inside UI components or filenames; always read from `src/config/version.ts` (`peekVersionInfo()` / `consumeNextExportVersion()`). Run `node scripts/bump-version.mjs patch` when preparing a new release commit.
3. **Export Filenames:** Every exported WAV or VST3 ZIP must include the auto-incremented tag (`vX.Y.Z-bNNN`).
4. **Honest VST3 Scope:** Native `.vst3` binaries are compiled via CMake / GitHub Actions (`.github/workflows/build-vst3.yml`), not inside the browser runtime.
5. **Styling:** Tailwind CSS v4 (`@import "tailwindcss";` in `src/index.css`). Keep the Vovious-matched matte graphite/charcoal aesthetic (`#28282B` / `#303033` / `#343437`, adjustable via `UI Brightness`) with pitch-mapped blue → violet → magenta → crimson note blobs and continuous white pitch trace.

---

## 4. Changelog Summary (Recent)
- **`v1.9.0`** — Added **Native Stereo Harmony & Haas Doubler Engine + One-Click Auto Key Detection** inside Cubase VST3/ARA 2: added 7 APVTS Harmony parameters (`harmony_third`, `harmony_fifth`, `harmony_octave`, `doubler_on`, `harmony_mix`, `harmony_spread`, `harmony_formant`) persisted in `.cpr`; upgraded `RenderSnapshot` & `VoxeraARAPlaybackRenderer` to **true stereo L/R playback** (zero overhead when harmonies are off) with diatonic 3rd/5th, sub-octave, Haas-delayed detuned stereo Doubler, formant offset, and soft-clip safety limiter; added **Krumhansl-Schmuckler tonal key detection** (`Detect` button in toolbar); added **`Tune | Harmony` inspector tabs**, **translucent harmony guide ribbons** behind lead blobs, **ruler click/drag-to-seek** for exact `Split` placement, and crisp root-label behavior (`C4` bright orange only when `Maj`/`Min` active); synced all 5 C++ files to `src/data/vstTemplates.ts`.
- **`v1.8.0`** — Completed **Vovious-parity editing workflow & diatonic Key/Scale engine** inside native Cubase VST3/ARA 2: added APVTS `key_root` (`C..B`) & `scale_mode` (`Chr`/`Maj`/`Min`) dropdowns persisted in `.cpr` with **diatonic row shading, amber tonic markers, and scale-aware `Auto`/drag/double-click snapping**; added **hollow ghost original-pitch outlines + vertical shift tethers** when dragging notes (so shifted notes like `C#4 (+1.2st)` clearly show distance from original pitch); upgraded the **left piano key rail** with matte natural/recessed black key caps and live violet/emerald key glow for selected & playing notes; added **Undo/Redo** (`Ctrl+Z`/`Ctrl+Y`, 40-step bounded stack), **Split** (`S`, at playhead or midpoint), **Glue** (`G`, merges closest neighbor), **Right-click per-note reset**, **Up/Down arrow nudging** (`Shift` = ±0.1st), hover tooltips/cursor (`UpDownResizeCursor`), and overflow-safe responsive toolbar layout; synced all 5 C++ files to `src/data/vstTemplates.ts`.
- **`v1.7.1`** — Fixed Windows VST3 build error `C2440: cannot convert from 'const std::string' to 'const char *'` in `vst3-ara2/Source/ARADocumentController.cpp` (`audioSource->getPersistentID()` returns `const std::string&` in ARA SDK 2.2.0 / JUCE 8; switched to `const std::string&` + `!rawId.empty()` / `rawId.c_str()`, synced to `src/data/vstTemplates.ts`).
- **`v1.7.0`** — Connected **all 6 inspector tuning macros** (`Pitch Shift`, `Formant Shift`, `Correction`, `Drift Smooth`, `Transition`, `Vibrato Keep`) directly to live C++ ARA 2 audio & UI: upgraded `PSOLAShifter` with sample-rate-independent slow-drift / vibrato splitting, contour-aware shifting, raised-cosine legato glides across touching notes, and continuous grain phase (bit-transparent when unedited); added **Cubase `.cpr` note-edit persistence** (`doStoreObjectsToStream` / `doRestoreObjectsFromStream` with `"LTU1"` header + `pendingEdits_` deferred restore); wired live `Drift Smooth`/`Vibrato Keep` flattening onto the white pitch curve & blobs and added selected-note `Δst` readout in `PluginEditor.cpp` (synced to `src/data/vstTemplates.ts`).
- **`v1.6.0`** — Implemented **real-time tuned vocal playback in Cubase ARA 2**: added custom `VoxeraARAPlaybackRenderer` (`ARADocumentController.h/.cpp`) reading immutable/swapped `RenderSnapshot` buffers rendered by `PSOLAShifter` (with lock-free-safe `SpinLock` try-lock, retired-buffer GC on message thread, and dry `ARAAudioSourceReader` fallback before editor analysis); wired `prepareToPlayForARA` / `releaseResourcesForARA` / `processBlockForARA` + live bypass sync in `PluginProcessor.cpp`; added **25Hz live Cubase playhead cursor & auto-scroll** across main grid and minimap, debounced re-renders on note drag/`Auto`/`Reset`/APVTS edits, crisp dark backing stroke under the white pitch curve, and tighter breath-sliver filtering (`dur >= 0.072s`, `>= 7` voiced frames, `meanRms >= 0.085`) in `PitchDetector.cpp` (synced to `src/data/vstTemplates.ts`).
- **`v1.5.0`** — Brought native Cubase VST3/ARA 2 UI & pitch analysis to Vovious Web Studio parity: upgraded `vst3-ara2/Source/AudioEngine/PitchDetector.cpp` with DC removal, dynamic RMS gate, continuity-biased multi-candidate YIN, 3-point median despike + Gaussian smoothing, and running-median segmentation (eliminates octave spikes & note shattering); added custom `VoviousLookAndFeel`, sculpted organic gradient note blobs, soft filled ghost waveform polygon, percentile MIDI auto-zoom, gapped white pitch curve, note+cents labels, `Fit` toggle button, and gray-waveform minimap in `PluginEditor.h/.cpp` (synced to `src/data/vstTemplates.ts`).
- **`v1.4.0`** — Replaced the native VST3/ARA 2 placeholder blobs in `PluginEditor.cpp` with **real Cubase vocal waveform & YIN-detected note rendering** via `ARADocumentController` (600-bucket peaks, Vovious color stops, white pitch contour, `Auto`/`Reset`/`Blobs`/`Curve`/`Labels` toolbar, interactive drag/double-click snap/minimap/zoom/scroll) and rebuilt the right APVTS inspector with **responsive layout** so nothing clips or overlaps inside Cubase Pro's short Lower Zone (synced to `src/data/vstTemplates.ts`).
- **`v1.3.1`** — Fixed Windows VST3 build error `C2039: 'ARAAudioSourceReader': is not a member of 'juce'` by adding `#include <juce_audio_formats/juce_audio_formats.h>` and `reader.isValid()` guard in `vst3-ara2/Source/ARADocumentController.cpp` (and synced to `src/data/vstTemplates.ts`).
- **`v1.3.0`** — Added **Harmony & Voice Doubling** stereo engine (diatonic 3rd/5th/Octave/Doubler with Haas spread, detune, pan, formant offset, live piano-roll guide ribbons, and WAV mix export); implemented **interactive JUCE 8 APVTS controls & XML state persistence** inside `vst3-ara2/` (synced with `vstTemplates.ts`); aligned `CubaseAraView.tsx` platform text with Windows (x64) workflow.
- **`v1.2.2`** — Added MIDI reference melody snapping (`midiParser.ts`, `AutoPitchDialog.tsx`), A/B comparison snapshots, vocal-to-MIDI export, and beat mixing in WAV export.
- **`v1.2.0`** — Added vocal note merging (Glue), touching-note crossfades, and refined Vovious UI controls.

---

## 5. Recommended Next Milestones (Tiếp tục phát triển từ đây)

1. **True Spectral Envelope / STFT Cepstral Formant Warping (Web & C++20):** Upgrade the 1-pole formant tilt in `psolaEngine.ts` and `vst3-ara2/Source/AudioEngine/PSOLAShifter.cpp` to a true STFT/cepstral envelope lifter for studio-grade >±5 semitone shifts.
2. **Per-Note Formant / Vibrato / Gain Overrides in Cubase:** Allow clicking a note to tweak its own local `Vibrato`, `Formant`, and `Gain` independently from global sliders (exact Melodyne/Vovious per-blob depth).
3. **Separate Harmony Stem Export & Inno Setup Installer:** Multi-stem harmony ZIP export on Web + Inno Setup Windows installer (`.exe` auto-copies to `C:\Program Files\Common Files\VST3`) in `.github/workflows/build-vst3.yml`.
