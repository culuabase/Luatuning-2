#include "PluginEditor.h"
#include "AudioEngine/VocalPresetConfig.h"
#include <algorithm>
#include <cmath>

namespace {

juce::Colour midiToVoviousColour(float midi, float deviation) {
    const float pitchNorm = std::clamp((midi - 53.0f) / 17.0f, 0.0f, 1.0f);
    const float exprShift = std::clamp(deviation, 0.0f, 1.0f) * 0.45f;
    const float t = std::clamp(pitchNorm * 0.62f + exprShift * 0.85f, 0.0f, 1.0f);

    struct Stop { float pos; float r, g, b; };
    static const Stop kStops[5] = {
        { 0.00f,  62.0f, 0.0f, 255.0f }, // electric blue-indigo
        { 0.32f,  92.0f, 0.0f, 240.0f }, // vivid blue-violet
        { 0.58f, 146.0f, 0.0f, 198.0f }, // royal purple
        { 0.80f, 206.0f, 0.0f, 134.0f }, // hot magenta
        { 1.00f, 242.0f, 0.0f,  66.0f }, // crimson-pink
    };

    float r = 146.0f, g = 0.0f, b = 198.0f;
    for (int i = 0; i < 4; ++i) {
        if (t >= kStops[i].pos && t <= kStops[i + 1].pos) {
            const float u = (t - kStops[i].pos) / std::max(1e-5f, kStops[i + 1].pos - kStops[i].pos);
            r = kStops[i].r + (kStops[i + 1].r - kStops[i].r) * u;
            g = kStops[i].g + (kStops[i + 1].g - kStops[i].g) * u;
            b = kStops[i].b + (kStops[i + 1].b - kStops[i].b) * u;
            break;
        }
    }
    return juce::Colour::fromRGB(
        static_cast<juce::uint8>(std::clamp(r, 0.0f, 255.0f)),
        static_cast<juce::uint8>(std::clamp(g, 0.0f, 255.0f)),
        static_cast<juce::uint8>(std::clamp(b, 0.0f, 255.0f)));
}

juce::String midiToNoteLabel(float midi) {
    static const char* kNotes[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    const int rounded = static_cast<int>(std::round(midi));
    const int pc = ((rounded % 12) + 12) % 12;
    const int oct = (rounded / 12) - 1;
    return juce::String(kNotes[pc]) + juce::String(oct);
}

} // namespace

VoxeraAudioProcessorEditor::VoxeraAudioProcessorEditor(VoxeraAudioProcessor& p)
    : AudioProcessorEditor(&p),
      AudioProcessorEditorARAExtension(&p),
      processor_(p) {
    styleToolButton(autoBtn_, false);
    styleToolButton(resetBtn_, false);
    styleToolButton(blobsBtn_, true);
    styleToolButton(curveBtn_, true);
    styleToolButton(labelsBtn_, true);

    blobsBtn_.setToggleState(showBlobs_, juce::dontSendNotification);
    curveBtn_.setToggleState(showCurve_, juce::dontSendNotification);
    labelsBtn_.setToggleState(showLabels_, juce::dontSendNotification);

    autoBtn_.onClick = [this] {
        if (auto* ctrl = getSpecialisedController()) {
            if (auto* src = getActiveAudioSource()) {
                const float corr = processor_.getAPVTS().getRawParameterValue("correction")->load() / 100.0f;
                ctrl->applyAutoCorrection(src, corr);
                cachedData_ = ctrl->copyAnalyzedSource(src);
                repaint();
            }
        }
    };
    resetBtn_.onClick = [this] {
        if (auto* ctrl = getSpecialisedController()) {
            if (auto* src = getActiveAudioSource()) {
                ctrl->resetNotes(src);
                cachedData_ = ctrl->copyAnalyzedSource(src);
                repaint();
            }
        }
    };
    blobsBtn_.onClick = [this] { showBlobs_ = blobsBtn_.getToggleState(); repaint(); };
    curveBtn_.onClick = [this] { showCurve_ = curveBtn_.getToggleState(); repaint(); };
    labelsBtn_.onClick = [this] { showLabels_ = labelsBtn_.getToggleState(); repaint(); };

    styleSlider(pitchShiftSlider_, " st");
    styleSlider(formantShiftSlider_, " st");
    styleSlider(correctionSlider_, " %");
    styleSlider(driftSmoothSlider_, " %");
    styleSlider(transitionMsSlider_, " ms");
    styleSlider(vibratoKeepSlider_, " %");

    for (auto* toggle : { &formantLockToggle_, &bypassToggle_ }) {
        toggle->setColour(juce::ToggleButton::textColourId, juce::Colour(0xffe4e4e7));
        toggle->setColour(juce::ToggleButton::tickColourId, juce::Colour(0xfff97316));
        toggle->setColour(juce::ToggleButton::tickDisabledColourId, juce::Colour(0xff52525b));
        addAndMakeVisible(*toggle);
    }

    auto& apvts = processor_.getAPVTS();
    pitchShiftAttach_   = std::make_unique<SliderAttachment>(apvts, "pitch_shift", pitchShiftSlider_);
    formantShiftAttach_ = std::make_unique<SliderAttachment>(apvts, "formant_shift", formantShiftSlider_);
    correctionAttach_   = std::make_unique<SliderAttachment>(apvts, "correction", correctionSlider_);
    driftSmoothAttach_  = std::make_unique<SliderAttachment>(apvts, "drift_smooth", driftSmoothSlider_);
    transitionMsAttach_ = std::make_unique<SliderAttachment>(apvts, "transition_ms", transitionMsSlider_);
    vibratoKeepAttach_  = std::make_unique<SliderAttachment>(apvts, "vibrato_keep", vibratoKeepSlider_);
    formantLockAttach_  = std::make_unique<ButtonAttachment>(apvts, "formant_lock", formantLockToggle_);
    bypassAttach_       = std::make_unique<ButtonAttachment>(apvts, "bypass", bypassToggle_);

    setSize(1080, 480);
    setResizeLimits(720, 340, 2560, 1440);
    setResizable(true, true);

    refreshFromARA();
    startTimerHz(4);
}

VoxeraAudioProcessorEditor::~VoxeraAudioProcessorEditor() {
    stopTimer();
}

void VoxeraAudioProcessorEditor::styleToolButton(juce::TextButton& btn, bool isToggle) {
    btn.setClickingTogglesState(isToggle);
    btn.setColour(juce::TextButton::buttonColourId, juce::Colour(0xff252529));
    btn.setColour(juce::TextButton::buttonOnColourId, juce::Colour(0xff6d28d9));
    btn.setColour(juce::TextButton::textColourOffId, juce::Colour(0xffd4d4d8));
    btn.setColour(juce::TextButton::textColourOnId, juce::Colour(0xffffffff));
    addAndMakeVisible(btn);
}

void VoxeraAudioProcessorEditor::styleSlider(juce::Slider& slider, const juce::String& suffix) {
    slider.setSliderStyle(juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle(juce::Slider::TextBoxRight, false, 50, 18);
    slider.setTextValueSuffix(suffix);
    slider.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1e1e21));
    slider.setColour(juce::Slider::trackColourId, juce::Colour(0xff8b5cf6));
    slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xfff4f4f5));
    slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xfff4f4f5));
    slider.setColour(juce::Slider::textBoxBackgroundColourId, juce::Colour(0xff232326));
    slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colour(0xff3f3f46));
    addAndMakeVisible(slider);
}

VoxeraARADocumentController* VoxeraAudioProcessorEditor::getSpecialisedController() const noexcept {
    if (!isARAEditorView()) return nullptr;
    auto* ev = getARAEditorView();
    if (ev == nullptr) return nullptr;
    return juce::ARADocumentControllerSpecialisation::getSpecialisedDocumentController<VoxeraARADocumentController>(
        ev->getDocumentController());
}

juce::ARAAudioSource* VoxeraAudioProcessorEditor::getActiveAudioSource() const noexcept {
    if (!isARAEditorView()) return nullptr;
    auto* ev = getARAEditorView();
    if (ev == nullptr) return nullptr;
    const auto& viewSel = ev->getViewSelection();
    const auto& selRegions = viewSel.getPlaybackRegions();
    if (!selRegions.empty() && selRegions.front() != nullptr) {
        if (auto* mod = selRegions.front()->getAudioModification()) {
            if (auto* src = static_cast<juce::ARAAudioSource*>(mod->getAudioSource())) return src;
        }
    }
    if (auto* ctrl = getSpecialisedController()) {
        if (auto* doc = ctrl->getDocument()) {
            auto& sources = doc->getAudioSources();
            if (!sources.empty()) return sources.front();
        }
    }
    return nullptr;
}

void VoxeraAudioProcessorEditor::fitMidiRangeToNotes() {
    if (cachedData_.notes.empty()) {
        minMidi_ = 48.0f;
        maxMidi_ = 74.0f;
        return;
    }
    float lo = 127.0f, hi = 0.0f;
    for (const auto& n : cachedData_.notes) {
        lo = std::min(lo, std::min(n.originalMidi, n.targetMidi));
        hi = std::max(hi, std::max(n.originalMidi, n.targetMidi));
    }
    minMidi_ = std::floor(lo) - 3.0f;
    maxMidi_ = std::ceil(hi) + 3.0f;
    if (maxMidi_ - minMidi_ < 14.0f) {
        const float mid = 0.5f * (minMidi_ + maxMidi_);
        minMidi_ = mid - 7.0f;
        maxMidi_ = mid + 7.0f;
    }
}

void VoxeraAudioProcessorEditor::refreshFromARA() {
    auto* ctrl = getSpecialisedController();
    auto* src = getActiveAudioSource();
    if (ctrl == nullptr || src == nullptr) {
        araSampleAccessOk_ = false;
        return;
    }

    araSampleAccessOk_ = src->isSampleAccessEnabled();
    if (araSampleAccessOk_) {
        ctrl->analyzeAudioSourceIfNeeded(src);
    }

    auto data = ctrl->copyAnalyzedSource(src);
    const bool sourceChanged = (src != activeSourcePtr_);
    const bool countChanged = (data.notes.size() != cachedData_.notes.size());

    if (sourceChanged || countChanged) {
        activeSourcePtr_ = src;
        cachedData_ = std::move(data);
        if (!cachedData_.notes.empty()) {
            viewStartSec_ = 0.0;
            viewSpanSec_ = std::clamp(cachedData_.durationSec, 3.0, 12.0);
            fitMidiRangeToNotes();
        }
        repaint();
    }
}

void VoxeraAudioProcessorEditor::timerCallback() {
    if (draggingNoteId_ < 0 && !draggingMinimap_) {
        refreshFromARA();
    }
}

VoxeraAudioProcessorEditor::LayoutMetrics VoxeraAudioProcessorEditor::computeMetrics() const noexcept {
    LayoutMetrics m;
    const int w = getWidth();
    const int h = getHeight();
    m.topBarH = 38;
    m.rulerH = 22;
    m.keyRailW = 48;
    m.inspectorW = juce::jlimit(220, 260, w / 4);
    m.minimapH = (h < 390) ? 34 : 44;
    m.gridX = m.keyRailW;
    m.gridY = m.topBarH + m.rulerH;
    m.gridW = juce::jmax(100, w - m.inspectorW - m.keyRailW);
    m.gridH = juce::jmax(120, h - m.topBarH - m.rulerH - m.minimapH);
    m.minimapY = h - m.minimapH;
    return m;
}

float VoxeraAudioProcessorEditor::midiToY(float midi, const LayoutMetrics& m) const noexcept {
    const float span = std::max(1.0f, maxMidi_ - minMidi_);
    const float norm = (maxMidi_ - midi) / span;
    return static_cast<float>(m.gridY) + norm * static_cast<float>(m.gridH);
}

float VoxeraAudioProcessorEditor::yToMidi(float y, const LayoutMetrics& m) const noexcept {
    const float span = std::max(1.0f, maxMidi_ - minMidi_);
    const float norm = (y - static_cast<float>(m.gridY)) / std::max(1.0f, static_cast<float>(m.gridH));
    return maxMidi_ - norm * span;
}

float VoxeraAudioProcessorEditor::timeToX(double t, const LayoutMetrics& m) const noexcept {
    const double span = std::max(0.5, viewSpanSec_);
    return static_cast<float>(m.gridX) + static_cast<float>((t - viewStartSec_) / span) * static_cast<float>(m.gridW);
}

double VoxeraAudioProcessorEditor::xToTime(float x, const LayoutMetrics& m) const noexcept {
    const double span = std::max(0.5, viewSpanSec_);
    return viewStartSec_ + (static_cast<double>(x - static_cast<float>(m.gridX)) / std::max(1.0f, static_cast<float>(m.gridW))) * span;
}

int VoxeraAudioProcessorEditor::hitTestNoteId(juce::Point<int> pos) const noexcept {
    const auto m = computeMetrics();
    if (pos.x < m.gridX || pos.x > m.gridX + m.gridW || pos.y < m.gridY || pos.y > m.gridY + m.gridH)
        return -1;

    const float rowH = static_cast<float>(m.gridH) / std::max(1.0f, maxMidi_ - minMidi_);
    const float halfH = std::max(7.0f, rowH * 0.46f);
    for (const auto& n : cachedData_.notes) {
        if (n.isUnvoiced) continue;
        const float x1 = timeToX(n.startSec, m);
        const float x2 = timeToX(n.endSec, m);
        const float y = midiToY(n.targetMidi, m);
        if (static_cast<float>(pos.x) >= x1 && static_cast<float>(pos.x) <= std::max(x1 + 8.0f, x2) &&
            std::abs(static_cast<float>(pos.y) - y) <= halfH) {
            return n.id;
        }
    }
    return -1;
}

void VoxeraAudioProcessorEditor::mouseDown(const juce::MouseEvent& e) {
    const auto m = computeMetrics();
    const auto pos = e.getPosition();

    // Minimap jump
    if (pos.y >= m.minimapY && pos.x < m.gridX + m.gridW && cachedData_.durationSec > 0.1) {
        draggingMinimap_ = true;
        const double frac = std::clamp(static_cast<double>(pos.x) / std::max(1, m.gridX + m.gridW), 0.0, 1.0);
        viewStartSec_ = std::clamp(frac * cachedData_.durationSec - viewSpanSec_ * 0.5,
                                   0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
        repaint();
        return;
    }

    const int hit = hitTestNoteId(pos);
    selectedNoteId_ = hit;
    if (hit >= 0) {
        for (const auto& n : cachedData_.notes) {
            if (n.id == hit) {
                draggingNoteId_ = hit;
                dragStartY_ = static_cast<float>(pos.y);
                dragStartTargetMidi_ = n.targetMidi;
                break;
            }
        }
    }
    repaint();
}

void VoxeraAudioProcessorEditor::mouseDrag(const juce::MouseEvent& e) {
    const auto m = computeMetrics();
    const auto pos = e.getPosition();

    if (draggingMinimap_ && cachedData_.durationSec > 0.1) {
        const double frac = std::clamp(static_cast<double>(pos.x) / std::max(1, m.gridX + m.gridW), 0.0, 1.0);
        viewStartSec_ = std::clamp(frac * cachedData_.durationSec - viewSpanSec_ * 0.5,
                                   0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
        repaint();
        return;
    }

    if (draggingNoteId_ >= 0) {
        const float dy = dragStartY_ - static_cast<float>(pos.y);
        const float midiPerPx = std::max(1.0f, maxMidi_ - minMidi_) / std::max(1.0f, static_cast<float>(m.gridH));
        const float scale = e.mods.isShiftDown() ? 0.25f : 1.0f;
        float nextMidi = std::clamp(dragStartTargetMidi_ + dy * midiPerPx * scale, 36.0f, 88.0f);
        if (!e.mods.isShiftDown() && !e.mods.isAltDown()) {
            nextMidi = std::round(nextMidi);
        }
        for (auto& n : cachedData_.notes) {
            if (n.id == draggingNoteId_) {
                n.targetMidi = nextMidi;
                break;
            }
        }
        if (auto* ctrl = getSpecialisedController()) {
            if (auto* src = getActiveAudioSource()) {
                ctrl->setNoteTargetMidi(src, draggingNoteId_, nextMidi);
            }
        }
        repaint();
    }
}

void VoxeraAudioProcessorEditor::mouseUp(const juce::MouseEvent&) {
    draggingNoteId_ = -1;
    draggingMinimap_ = false;
}

void VoxeraAudioProcessorEditor::mouseDoubleClick(const juce::MouseEvent& e) {
    const int hit = hitTestNoteId(e.getPosition());
    if (hit < 0) return;
    for (auto& n : cachedData_.notes) {
        if (n.id == hit) {
            n.targetMidi = std::round(n.originalMidi);
            if (auto* ctrl = getSpecialisedController()) {
                if (auto* src = getActiveAudioSource()) {
                    ctrl->setNoteTargetMidi(src, hit, n.targetMidi);
                }
            }
            break;
        }
    }
    repaint();
}

void VoxeraAudioProcessorEditor::mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) {
    if (cachedData_.durationSec <= 0.1) return;
    if (e.mods.isCtrlDown() || e.mods.isCommandDown()) {
        const float factor = (wheel.deltaY > 0.0f) ? 0.82f : 1.22f;
        viewSpanSec_ = std::clamp(viewSpanSec_ * factor, 1.5, std::max(4.0, cachedData_.durationSec));
    } else {
        const double delta = -(wheel.deltaX != 0.0f ? wheel.deltaX : wheel.deltaY) * viewSpanSec_ * 0.45;
        viewStartSec_ = std::clamp(viewStartSec_ + delta, 0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
    }
    repaint();
}

void VoxeraAudioProcessorEditor::paint(juce::Graphics& g) {
    const int w = getWidth();
    const int h = getHeight();
    const auto m = computeMetrics();

    // 1. Matte Vovious charcoal base
    g.fillAll(juce::Colour(0xff28282b));

    // 2. Top toolbar
    g.setColour(juce::Colour(0xff343437));
    g.fillRect(0, 0, w, m.topBarH);
    g.setColour(juce::Colour(0xff141416));
    g.fillRect(0, m.topBarH - 1, w, 1);

    g.setColour(juce::Colour(0xfff4f4f5));
    g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
    g.drawText(juce::String(juce::CharPointer_UTF8("L\xE1\xBB\xAD" "aTuning v")) + voxera::config::kPluginVersion,
               14, 0, 150, m.topBarH, juce::Justification::left);

    const bool araBound = processor_.isBoundToARA();
    const int voicedCount = static_cast<int>(cachedData_.notes.size());
    juce::String statusText;
    juce::Colour statusCol;
    if (!araBound) {
        statusText = "VST3 INSERT";
        statusCol = juce::Colour(0xfff97316);
    } else if (voicedCount > 0) {
        statusText = "ARA 2 LIVE | " + juce::String(voicedCount) + " notes";
        statusCol = juce::Colour(0xffa78bfa);
    } else if (araSampleAccessOk_) {
        statusText = "ARA 2 | READY";
        statusCol = juce::Colour(0xff38bdf8);
    } else {
        statusText = "ARA 2 | WAIT AUDIO";
        statusCol = juce::Colour(0xfffbbf24);
    }
    g.setColour(statusCol);
    g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
    const int statusX = juce::jmax(136 + 5 * 50 + 6, w - m.inspectorW - 190);
    const int statusW = juce::jmax(0, (w - m.inspectorW - 10) - statusX);
    if (statusW > 48) {
        g.drawText(statusText, statusX, 0, statusW, m.topBarH, juce::Justification::right);
    }

    // 3. Ruler + Time ticks
    g.setColour(juce::Colour(0xff2c2c2f));
    g.fillRect(0, m.topBarH, w - m.inspectorW, m.rulerH);
    g.setColour(juce::Colour(0xff1c1c1f));
    g.fillRect(0, m.gridY - 1, w - m.inspectorW, 1);

    const double secStep = (viewSpanSec_ <= 4.0) ? 0.5 : (viewSpanSec_ <= 10.0 ? 1.0 : 2.0);
    const double firstTick = std::floor(viewStartSec_ / secStep) * secStep;
    g.setFont(juce::FontOptions(10.0f));
    for (double t = firstTick; t <= viewStartSec_ + viewSpanSec_ + secStep; t += secStep) {
        if (t < 0.0) continue;
        const float x = timeToX(t, m);
        if (x < static_cast<float>(m.gridX) || x > static_cast<float>(m.gridX + m.gridW)) continue;
        g.setColour(juce::Colour(0xff71717a));
        g.drawText(juce::String(t, 1) + "s", static_cast<int>(x) + 3, m.topBarH, 42, m.rulerH, juce::Justification::centredLeft);
        g.setColour(juce::Colour(0x28000000));
        g.drawVerticalLine(static_cast<int>(x), static_cast<float>(m.topBarH), static_cast<float>(m.gridY + m.gridH));
    }

    // 4. Piano Key Rail & Horizontal Pitch Rows
    g.setColour(juce::Colour(0xff2e2e31));
    g.fillRect(0, m.gridY, m.keyRailW, m.gridH);

    const int loMidi = static_cast<int>(std::floor(minMidi_));
    const int hiMidi = static_cast<int>(std::ceil(maxMidi_));
    const float rowH = static_cast<float>(m.gridH) / std::max(1.0f, maxMidi_ - minMidi_);
    for (int midi = loMidi; midi <= hiMidi; ++midi) {
        const int pc = ((midi % 12) + 12) % 12;
        const bool isBlack = (pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10);
        const float yCenter = midiToY(static_cast<float>(midi), m);
        const float yTop = yCenter - rowH * 0.5f;

        g.setColour(isBlack ? juce::Colour(0xff2a2a2e) : juce::Colour(0xff343439));
        g.fillRect(static_cast<float>(m.gridX), yTop, static_cast<float>(m.gridW), rowH);
        g.setColour(juce::Colour(0xff212124));
        g.drawHorizontalLine(static_cast<int>(yTop), static_cast<float>(m.gridX), static_cast<float>(m.gridX + m.gridW));

        if (rowH >= 8.5f || pc == 0 || pc == 5 || pc == 7) {
            g.setColour(isBlack ? juce::Colour(0xff71717a) : juce::Colour(0xffc4c4cc));
            g.setFont(juce::FontOptions(9.5f));
            g.drawText(midiToNoteLabel(static_cast<float>(midi)),
                       2, static_cast<int>(yTop), m.keyRailW - 6, static_cast<int>(std::max(10.0f, rowH)),
                       juce::Justification::centredRight);
        }
    }

    // Clip canvas drawing inside grid rect
    g.saveState();
    g.reduceClipRegion(m.gridX, m.gridY, m.gridW, m.gridH);

    // 5. Real Ghost Vocal Waveform (drawn directly from Cubase ARAAudioSource)
    if (!cachedData_.waveformPeaks.empty() && cachedData_.durationSec > 0.05) {
        const int nPeaks = static_cast<int>(cachedData_.waveformPeaks.size());
        const float midY = static_cast<float>(m.gridY) + static_cast<float>(m.gridH) * 0.5f;
        const float maxAmp = static_cast<float>(m.gridH) * 0.36f;
        g.setColour(juce::Colour(0x22ffffff));
        for (int b = 0; b < nPeaks; ++b) {
            const double t = (static_cast<double>(b) / static_cast<double>(nPeaks)) * cachedData_.durationSec;
            const float x = timeToX(t, m);
            if (x < static_cast<float>(m.gridX) - 2.0f || x > static_cast<float>(m.gridX + m.gridW) + 2.0f) continue;
            const float amp = cachedData_.waveformPeaks[static_cast<size_t>(b)] * maxAmp;
            g.drawVerticalLine(static_cast<int>(x), midY - amp, midY + amp);
        }
    }

    // 6. Real YIN-Detected Vocal Note Blobs + Continuous White Pitch Trace
    if (!cachedData_.notes.empty()) {
        juce::Path pitchLine;
        bool startedLine = false;
        const float blobH = std::clamp(rowH * 0.82f, 8.0f, 24.0f);

        for (const auto& n : cachedData_.notes) {
            const float x1 = timeToX(n.startSec, m);
            const float x2 = timeToX(n.endSec, m);
            if (x2 < static_cast<float>(m.gridX) || x1 > static_cast<float>(m.gridX + m.gridW)) continue;

            const float bw = std::max(8.0f, x2 - x1);
            const float by = midiToY(n.targetMidi, m);
            const float dev = std::abs(n.targetMidi - n.originalMidi);
            const auto baseCol = midiToVoviousColour(n.targetMidi, dev);
            const bool isSel = (n.id == selectedNoteId_);

            if (showBlobs_) {
                g.setColour(baseCol.withAlpha(isSel ? 0.98f : 0.86f));
                g.fillRoundedRectangle(x1, by - blobH * 0.5f, bw, blobH, 5.0f);

                g.setColour(isSel ? juce::Colour(0xfff97316) : baseCol.brighter(0.35f).withAlpha(0.65f));
                g.drawRoundedRectangle(x1, by - blobH * 0.5f, bw, blobH, 5.0f, isSel ? 1.8f : 0.9f);

                g.setColour(juce::Colour(0x45000000));
                g.drawHorizontalLine(static_cast<int>(by), x1 + 3.0f, x1 + bw - 3.0f);

                if (showLabels_ && bw >= 26.0f && blobH >= 11.0f) {
                    g.setColour(juce::Colour(0xf2ffffff));
                    g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
                    g.drawText(midiToNoteLabel(n.targetMidi),
                               static_cast<int>(x1) + 4, static_cast<int>(by - blobH * 0.5f),
                               static_cast<int>(bw) - 6, static_cast<int>(blobH),
                               juce::Justification::centredLeft);
                }
            }

            if (showCurve_ && !n.contour.empty()) {
                const float shiftDelta = n.targetMidi - n.originalMidi;
                for (const auto& pt : n.contour) {
                    if (!pt.voiced) continue;
                    const float px = timeToX(pt.timeSec, m);
                    const float py = midiToY(pt.midiPitch + shiftDelta, m);
                    if (!startedLine) {
                        pitchLine.startNewSubPath(px, py);
                        startedLine = true;
                    } else {
                        pitchLine.lineTo(px, py);
                    }
                }
            }
        }

        if (showCurve_ && startedLine) {
            g.setColour(juce::Colour(0xeef4f4f5));
            g.strokePath(pitchLine, juce::PathStrokeType(1.45f));
        }
    } else {
        // Honest empty state when Cubase hasn't handed over vocal clip audio yet
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(13.0f, juce::Font::bold));
        g.drawText(araBound
                       ? "Chon Audio Event vocal trong Cubase de tu dong phan tich YIN..."
                       : "Che do VST3 Insert (dung Audio -> Extensions -> LuaTuning cho ARA 2)",
                   m.gridX + 20, m.gridY + m.gridH / 2 - 18, m.gridW - 40, 36,
                   juce::Justification::centred);
    }

    g.restoreState();

    // 7. Bottom Minimap Navigator
    g.setColour(juce::Colour(0xff202023));
    g.fillRect(0, m.minimapY, w - m.inspectorW, m.minimapH);
    g.setColour(juce::Colour(0xff111113));
    g.fillRect(0, m.minimapY, w - m.inspectorW, 1);

    if (!cachedData_.notes.empty() && cachedData_.durationSec > 0.05) {
        const float mmW = static_cast<float>(w - m.inspectorW);
        for (const auto& n : cachedData_.notes) {
            const float mx = static_cast<float>(n.startSec / cachedData_.durationSec) * mmW;
            const float mw = std::max(2.0f, static_cast<float>((n.endSec - n.startSec) / cachedData_.durationSec) * mmW);
            const float normP = std::clamp((maxMidi_ - n.targetMidi) / std::max(1.0f, maxMidi_ - minMidi_), 0.0f, 1.0f);
            const float my = static_cast<float>(m.minimapY + 6) + normP * static_cast<float>(m.minimapH - 14);
            g.setColour(midiToVoviousColour(n.targetMidi, 0.0f).withAlpha(0.85f));
            g.fillRoundedRectangle(mx, my, mw, 3.5f, 1.5f);
        }

        const float vx = static_cast<float>(viewStartSec_ / cachedData_.durationSec) * mmW;
        const float vw = std::clamp(static_cast<float>(viewSpanSec_ / cachedData_.durationSec) * mmW, 18.0f, mmW);
        g.setColour(juce::Colour(0xd0ffffff));
        g.drawRoundedRectangle(vx, static_cast<float>(m.minimapY + 3), vw, static_cast<float>(m.minimapH - 6), 3.0f, 1.3f);
    }

    // 8. Right Adaptive Inspector Panel (ZERO overlap at 340px+ Cubase Lower Zone!)
    const int ix = w - m.inspectorW;
    g.setColour(juce::Colour(0xff303033));
    g.fillRect(ix, m.topBarH, m.inspectorW, h - m.topBarH);
    g.setColour(juce::Colour(0xff121214));
    g.fillRect(ix, m.topBarH, 1, h - m.topBarH);

    const int availH = h - m.topBarH - 12;
    const float rowStep = std::clamp(static_cast<float>(availH - 64) / 6.0f, 34.0f, 46.0f);
    const float startY = static_cast<float>(m.topBarH + 26);

    g.setColour(juce::Colour(0xffa1a1aa));
    g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
    g.drawText("MAIN VOICE & MACROS (APVTS)", ix + 14, m.topBarH + 6, m.inspectorW - 28, 16, juce::Justification::left);

    static const char* kLabels[6] = {
        "Pitch Shift", "Formant Shift", "Correction", "Drift Smooth", "Transition", "Vibrato Keep"
    };
    g.setColour(juce::Colour(0xffd4d4d8));
    g.setFont(juce::FontOptions(10.5f));
    for (int i = 0; i < 6; ++i) {
        const int ly = static_cast<int>(startY + static_cast<float>(i) * rowStep);
        g.drawText(kLabels[i], ix + 14, ly, m.inspectorW - 28, 14, juce::Justification::left);
    }
}

void VoxeraAudioProcessorEditor::resized() {
    const auto m = computeMetrics();
    const int w = getWidth();
    const int h = getHeight();

    // Top toolbar buttons placed cleanly between brand and status badge
    int bx = 136;
    const int by = 7;
    const int bh = 24;
    const int bw = 46;
    const int gap = 4;
    for (auto* b : { &autoBtn_, &resetBtn_, &blobsBtn_, &curveBtn_, &labelsBtn_ }) {
        b->setBounds(bx, by, bw, bh);
        bx += bw + gap;
    }

    // Right inspector controls scaled dynamically to fit Cubase Lower Zone cleanly!
    const int ix = w - m.inspectorW + 12;
    const int sw = m.inspectorW - 24;
    const int availH = h - m.topBarH - 12;
    const float rowStep = std::clamp(static_cast<float>(availH - 64) / 6.0f, 34.0f, 46.0f);
    const float startY = static_cast<float>(m.topBarH + 26);

    juce::Slider* sliders[6] = {
        &pitchShiftSlider_, &formantShiftSlider_, &correctionSlider_,
        &driftSmoothSlider_, &transitionMsSlider_, &vibratoKeepSlider_
    };
    for (int i = 0; i < 6; ++i) {
        const int sy = static_cast<int>(startY + static_cast<float>(i) * rowStep) + 14;
        sliders[i]->setBounds(ix, sy, sw, 20);
    }

    const int togglesY = static_cast<int>(startY + 6.0f * rowStep) + 4;
    const int halfW = (sw - 6) / 2;
    formantLockToggle_.setBounds(ix, togglesY, halfW + 14, 22);
    bypassToggle_.setBounds(ix + halfW + 16, togglesY, halfW - 10, 22);
}
