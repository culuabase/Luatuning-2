#include "PluginEditor.h"
#include "AudioEngine/VocalPresetConfig.h"
#include <algorithm>
#include <cmath>

namespace {

struct VoviousBlobColours {
    juce::Colour top;
    juce::Colour mid;
    juce::Colour bottom;
    juce::Colour solid;
};

VoviousBlobColours midiToVoviousColours(float midi, float exprIntensity) {
    const float pitchNorm = std::clamp((midi - 52.0f) / 18.0f, 0.0f, 1.0f);
    const float exprShift = std::clamp(exprIntensity, 0.0f, 1.0f) * 0.42f;
    const float t = std::clamp(pitchNorm * 0.64f + exprShift * 0.80f, 0.0f, 1.0f);

    // Authentic luminous Vovious spectrum: electric blue -> iris -> orchid -> rose-magenta -> coral-crimson
    struct Stop { float pos; float r, g, b; };
    static const Stop kStops[5] = {
        { 0.00f,  74.0f,  86.0f, 246.0f }, // electric indigo-blue
        { 0.28f, 114.0f,  76.0f, 238.0f }, // luminous iris violet
        { 0.56f, 166.0f,  68.0f, 214.0f }, // rich orchid purple
        { 0.80f, 224.0f,  70.0f, 152.0f }, // glowing rose magenta
        { 1.00f, 244.0f,  84.0f,  98.0f }, // vivid coral crimson
    };

    float r = 166.0f, g = 68.0f, b = 214.0f;
    for (int i = 0; i < 4; ++i) {
        if (t >= kStops[i].pos && t <= kStops[i + 1].pos) {
            const float u = (t - kStops[i].pos) / std::max(1e-5f, kStops[i + 1].pos - kStops[i].pos);
            r = kStops[i].r + (kStops[i + 1].r - kStops[i].r) * u;
            g = kStops[i].g + (kStops[i + 1].g - kStops[i].g) * u;
            b = kStops[i].b + (kStops[i + 1].b - kStops[i].b) * u;
            break;
        }
    }

    auto mk = [](float cr, float cg, float cb, float alpha) {
        return juce::Colour::fromRGBA(
            static_cast<juce::uint8>(std::clamp(cr, 0.0f, 255.0f)),
            static_cast<juce::uint8>(std::clamp(cg, 0.0f, 255.0f)),
            static_cast<juce::uint8>(std::clamp(cb, 0.0f, 255.0f)),
            static_cast<juce::uint8>(std::clamp(alpha * 255.0f, 0.0f, 255.0f)));
    };

    return {
        mk(r + 30.0f, g + 26.0f, b + 20.0f, 0.86f), // airy luminous top edge
        mk(r,         g,         b,         0.84f), // saturated translucent core
        mk(r - 24.0f, g - 18.0f, b - 20.0f, 0.88f), // grounded lower depth
        mk(r + 8.0f,  g + 8.0f,  b + 8.0f,  1.00f), // minimap solid dot
    };
}

juce::String midiToNoteLabel(float midi) {
    static const char* kNotes[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    const int rounded = static_cast<int>(std::round(midi));
    const int pc = ((rounded % 12) + 12) % 12;
    const int oct = (rounded / 12) - 1;
    return juce::String(kNotes[pc]) + juce::String(oct);
}

juce::String keyRootName(int root) {
    static const char* kNotes[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    return kNotes[((root % 12) + 12) % 12];
}

juce::String scaleShortName(int mode) {
    if (mode == 1) return "Maj";
    if (mode == 2) return "Min";
    return "Chr";
}

juce::String midiToLabelWithCents(float midi) {
    const int cents = static_cast<int>(std::round((midi - std::round(midi)) * 100.0f));
    juce::String s = midiToNoteLabel(midi);
    if (cents != 0) {
        s += (cents > 0 ? " +" : " ") + juce::String(cents);
    }
    return s;
}

} // namespace

// ============================================================================
// VoviousLookAndFeel — Crisp matte-graphite controls matching Web Studio
// ============================================================================
VoviousLookAndFeel::VoviousLookAndFeel() {
    setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xfff4f4f5));
    setColour(juce::Slider::textBoxBackgroundColourId, juce::Colour(0xff232326));
    setColour(juce::Slider::textBoxOutlineColourId, juce::Colour(0xff3c3c42));
    setColour(juce::ComboBox::backgroundColourId, juce::Colour(0xff252529));
    setColour(juce::ComboBox::textColourId, juce::Colour(0xfff4f4f5));
    setColour(juce::ComboBox::outlineColourId, juce::Colour(0xff3f3f46));
    setColour(juce::ComboBox::arrowColourId, juce::Colour(0xffa1a1aa));
    setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xff252529));
    setColour(juce::PopupMenu::textColourId, juce::Colour(0xffe4e4e7));
    setColour(juce::PopupMenu::highlightedBackgroundColourId, juce::Colour(0xff6d28d9));
    setColour(juce::PopupMenu::highlightedTextColourId, juce::Colour(0xffffffff));
}

void VoviousLookAndFeel::drawLinearSlider(juce::Graphics& g, int x, int y, int width, int height,
                                          float sliderPos, float /*minSliderPos*/, float /*maxSliderPos*/,
                                          juce::Slider::SliderStyle, juce::Slider& slider) {
    const float trackH = 3.5f;
    const float cy = static_cast<float>(y) + static_cast<float>(height) * 0.5f;
    const float rx = static_cast<float>(x);
    const float rw = static_cast<float>(width);

    // Recessed warm-graphite slider groove
    g.setColour(juce::Colour(0xff17161a));
    g.fillRoundedRectangle(rx, cy - trackH * 0.5f, rw, trackH, 1.75f);
    g.setColour(juce::Colour(0x18ffffff));
    g.drawHorizontalLine(static_cast<int>(cy + trackH * 0.5f), rx, rx + rw);

    // Bipolar center zero tick mark
    const bool isBipolar = slider.getMinimum() < 0.0 && slider.getMaximum() > 0.0;
    const float zeroX = isBipolar ? static_cast<float>(slider.getPositionOfValue(0.0)) : rx;
    if (isBipolar) {
        g.setColour(juce::Colour(0x55e4e4e7));
        g.fillRect(zeroX - 0.5f, cy - 5.5f, 1.0f, 11.0f);
    }

    // Active iris-to-orchid gradient fill
    const float fillStart = std::min(zeroX, sliderPos);
    const float fillEnd = std::max(zeroX, sliderPos);
    if (fillEnd > fillStart + 0.5f) {
        juce::ColourGradient grad(juce::Colour(0xff6366f1), fillStart, cy,
                                  juce::Colour(0xffd946ef), fillEnd, cy, false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(fillStart, cy - trackH * 0.5f, fillEnd - fillStart, trackH, 1.75f);
    }

    // Crisp Vovious brushed knob cap
    const float thumbR = slider.isMouseOverOrDragging() ? 5.8f : 5.2f;
    g.setColour(juce::Colour(0x66000000));
    g.fillEllipse(sliderPos - thumbR, cy - thumbR + 1.2f, thumbR * 2.0f, thumbR * 2.0f);
    juce::ColourGradient cap(slider.isMouseOverOrDragging() ? juce::Colour(0xffffffff) : juce::Colour(0xfff4f4f6),
                             sliderPos, cy - thumbR,
                             juce::Colour(0xffbcbcc6), sliderPos, cy + thumbR, false);
    g.setGradientFill(cap);
    g.fillEllipse(sliderPos - thumbR, cy - thumbR, thumbR * 2.0f, thumbR * 2.0f);
    g.setColour(juce::Colour(0xff18171c));
    g.drawEllipse(sliderPos - thumbR, cy - thumbR, thumbR * 2.0f, thumbR * 2.0f, 0.9f);
}

void VoviousLookAndFeel::drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                              const juce::Colour&,
                                              bool isHighlighted, bool isDown) {
    auto bounds = button.getLocalBounds().toFloat().reduced(0.5f);
    const bool on = button.getToggleState();
    const bool enabled = button.isEnabled();

    if (on) {
        juce::ColourGradient grad(juce::Colour(0xff7c3aed), bounds.getX(), bounds.getY(),
                                  juce::Colour(0xff5b21b6), bounds.getX(), bounds.getBottom(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(bounds, 4.0f);
        g.setColour(juce::Colour(0xffc4b5fd).withAlpha(0.75f));
        g.drawRoundedRectangle(bounds, 4.0f, 0.9f);
        return;
    }

    // Calm flat-matte buttons inside recessed Vovious capsule tracks
    juce::Colour bg = !enabled ? juce::Colour(0x00000000)
                               : (isDown ? juce::Colour(0xff18171b)
                                         : (isHighlighted ? juce::Colour(0xff3c3a42) : juce::Colour(0xff2c2a30)));
    juce::Colour border = !enabled ? juce::Colour(0x18ffffff)
                                   : (isHighlighted ? juce::Colour(0x45ffffff) : juce::Colour(0x20ffffff));

    g.setColour(bg);
    g.fillRoundedRectangle(bounds, 3.8f);
    g.setColour(border);
    g.drawRoundedRectangle(bounds, 3.8f, 0.85f);
}

void VoviousLookAndFeel::drawToggleButton(juce::Graphics& g, juce::ToggleButton& button,
                                          bool isHighlighted, bool) {
    const auto bounds = button.getLocalBounds().toFloat();
    const bool on = button.getToggleState();
    const float boxH = 14.0f;
    const float boxW = 26.0f;
    const float by = (bounds.getHeight() - boxH) * 0.5f;
    const juce::Rectangle<float> track(2.0f, by, boxW, boxH);

    g.setColour(on ? juce::Colour(0xff7c3aed) : juce::Colour(0xff232327));
    g.fillRoundedRectangle(track, boxH * 0.5f);
    g.setColour(on ? juce::Colour(0xffa78bfa)
                   : (isHighlighted ? juce::Colour(0xff71717a) : juce::Colour(0xff46464f)));
    g.drawRoundedRectangle(track, boxH * 0.5f, 1.0f);

    const float knobD = boxH - 4.0f;
    const float kx = on ? (track.getRight() - knobD - 2.0f) : (track.getX() + 2.0f);
    g.setColour(on ? juce::Colour(0xffffffff) : juce::Colour(0xffa1a1aa));
    g.fillEllipse(kx, by + 2.0f, knobD, knobD);

    g.setColour(on ? juce::Colour(0xfff4f4f5) : juce::Colour(0xffc4c4cc));
    g.setFont(juce::FontOptions(10.5f, on ? juce::Font::bold : juce::Font::plain));
    g.drawText(button.getButtonText(),
               static_cast<int>(track.getRight() + 7.0f), 0,
               static_cast<int>(bounds.getWidth() - track.getRight() - 8.0f),
               static_cast<int>(bounds.getHeight()),
               juce::Justification::centredLeft, true);
}

void VoviousLookAndFeel::drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                                      int, int, int, int, juce::ComboBox& box) {
    const auto bounds = juce::Rectangle<float>(0.0f, 0.0f, static_cast<float>(width), static_cast<float>(height)).reduced(0.5f);
    g.setColour(isButtonDown ? juce::Colour(0xff1e1e22)
                             : (box.isMouseOver() ? juce::Colour(0xff34343b) : juce::Colour(0xff26262b)));
    g.fillRoundedRectangle(bounds, 4.0f);
    g.setColour(box.isMouseOver() ? juce::Colour(0xff71717a) : juce::Colour(0xff3f3f46));
    g.drawRoundedRectangle(bounds, 4.0f, 1.0f);

    // Subtle chevron arrow
    const float cx = static_cast<float>(width) - 10.0f;
    const float cy = static_cast<float>(height) * 0.5f;
    juce::Path arrow;
    arrow.startNewSubPath(cx - 3.2f, cy - 1.6f);
    arrow.lineTo(cx, cy + 1.8f);
    arrow.lineTo(cx + 3.2f, cy - 1.6f);
    g.setColour(juce::Colour(0xffc4c4cc));
    g.strokePath(arrow, juce::PathStrokeType(1.4f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
}

void VoviousLookAndFeel::drawPopupMenuBackground(juce::Graphics& g, int width, int height) {
    g.fillAll(juce::Colour(0xff242429));
    g.setColour(juce::Colour(0xff45454f));
    g.drawRect(0, 0, width, height, 1);
}

void VoviousLookAndFeel::drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                                           bool isSeparator, bool isActive, bool isHighlighted,
                                           bool isTicked, bool,
                                           const juce::String& text, const juce::String&,
                                           const juce::Drawable*, const juce::Colour*) {
    if (isSeparator) {
        g.setColour(juce::Colour(0xff38383f));
        g.fillRect(area.getX() + 6, area.getCentreY(), area.getWidth() - 12, 1);
        return;
    }
    if (isHighlighted && isActive) {
        g.setColour(juce::Colour(0xff6d28d9));
        g.fillRoundedRectangle(area.reduced(2, 1).toFloat(), 3.0f);
    }
    g.setColour(isHighlighted ? juce::Colour(0xffffffff)
                              : (isTicked ? juce::Colour(0xffc4b5fd) : juce::Colour(0xffe4e4e7)));
    g.setFont(juce::FontOptions(11.0f, isTicked ? juce::Font::bold : juce::Font::plain));
    g.drawText(text, area.reduced(10, 0), juce::Justification::centredLeft, true);
}

juce::Font VoviousLookAndFeel::getTextButtonFont(juce::TextButton&, int) {
    return juce::Font(juce::FontOptions(10.0f, juce::Font::bold));
}

juce::Font VoviousLookAndFeel::getComboBoxFont(juce::ComboBox&) {
    return juce::Font(juce::FontOptions(10.0f, juce::Font::bold));
}

juce::Label* VoviousLookAndFeel::createSliderTextBox(juce::Slider& slider) {
    auto* l = juce::LookAndFeel_V4::createSliderTextBox(slider);
    l->setFont(juce::FontOptions(10.5f));
    l->setJustificationType(juce::Justification::centred);
    l->setBorderSize(juce::BorderSize<int>(1, 3, 1, 3));
    return l;
}

// ============================================================================
// VoxeraAudioProcessorEditor
// ============================================================================
VoxeraAudioProcessorEditor::VoxeraAudioProcessorEditor(VoxeraAudioProcessor& p)
    : AudioProcessorEditor(&p),
      AudioProcessorEditorARAExtension(&p),
      processor_(p) {
    setLookAndFeel(&lnf_);
    setWantsKeyboardFocus(true);

    // Key & Scale pickers
    keyBox_.addItemList(juce::StringArray { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" }, 1);
    scaleBox_.addItemList(juce::StringArray { "Chr", "Maj", "Min" }, 1);
    styleComboBox(keyBox_);
    styleComboBox(scaleBox_);

    styleToolButton(detectKeyBtn_, false);
    styleToolButton(autoBtn_, false);
    styleToolButton(resetBtn_, false);
    styleToolButton(undoBtn_, false);
    styleToolButton(redoBtn_, false);
    styleToolButton(splitBtn_, false);
    styleToolButton(glueBtn_, false);
    styleToolButton(blobsBtn_, true);
    styleToolButton(curveBtn_, true);
    styleToolButton(labelsBtn_, true);
    styleToolButton(fitBtn_, false);

    styleToolButton(tuneTabBtn_, true);
    styleToolButton(harmonyTabBtn_, true);
    styleToolButton(noteTabBtn_, true);
    styleToolButton(resetNoteBtn_, false);
    styleToolButton(hPresetOffBtn_, false);
    styleToolButton(hPresetDblBtn_, false);
    styleToolButton(hPresetTriadBtn_, false);
    styleToolButton(hPresetChoirBtn_, false);
    styleToolButton(abABtn_, true);
    styleToolButton(abBBtn_, true);
    tuneTabBtn_.setToggleState(true, juce::dontSendNotification);
    harmonyTabBtn_.setToggleState(false, juce::dontSendNotification);
    noteTabBtn_.setToggleState(false, juce::dontSendNotification);
    abABtn_.setToggleState(true, juce::dontSendNotification);
    abBBtn_.setToggleState(false, juce::dontSendNotification);

    detectKeyBtn_.setTooltip("Auto-detect song Key & Scale from analyzed vocal notes");
    autoBtn_.setTooltip("Snap all notes to Key/Scale using Correction %");
    resetBtn_.setTooltip("Reset all notes to original untuned pitch");
    undoBtn_.setTooltip("Undo note edit (Ctrl+Z)");
    redoBtn_.setTooltip("Redo note edit (Ctrl+Y)");
    splitBtn_.setTooltip("Split selected note at playhead or midpoint (S)");
    glueBtn_.setTooltip("Glue selected note with closest neighbor (G)");
    fitBtn_.setTooltip("Fit entire vocal clip into view");
    hPresetOffBtn_.setTooltip("Turn off all harmony & doubler voices");
    hPresetDblBtn_.setTooltip("Wide Haas stereo doubler (no pitch intervals)");
    hPresetTriadBtn_.setTooltip("Diatonic 3rd + 5th harmony bed");
    hPresetChoirBtn_.setTooltip("Full choir stack: 3rd + 5th + Sub-Octave + Doubler");
    abABtn_.setTooltip("Compare Snapshot A (saves current edits when switching)");
    abBBtn_.setTooltip("Compare Snapshot B (saves current edits when switching)");

    detectKeyBtn_.onClick = [this] {
        auto* ctrl = getSpecialisedController();
        auto* src = getActiveAudioSource();
        if (ctrl == nullptr || src == nullptr) return;
        int detRoot = 0;
        int detMode = 1;
        if (ctrl->detectKeyAndScale(src, detRoot, detMode)) {
            auto& apvts = processor_.getAPVTS();
            if (auto* p = apvts.getParameter("key_root"))
                p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(detRoot)));
            if (auto* p = apvts.getParameter("scale_mode"))
                p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(detMode)));
            lastKeyRoot_ = detRoot;
            lastScaleMode_ = detMode;
            if (readHarmonySettings().anyActive()) scheduleReRender();
            repaint();
        }
    };
    auto selectTab = [this](int tab) {
        inspectorTab_ = tab;
        tuneTabBtn_.setToggleState(tab == 0, juce::dontSendNotification);
        harmonyTabBtn_.setToggleState(tab == 1, juce::dontSendNotification);
        noteTabBtn_.setToggleState(tab == 2, juce::dontSendNotification);
        syncNoteInspectorControls();
        updateInspectorTabVisibility();
        repaint();
    };
    tuneTabBtn_.onClick    = [selectTab] { selectTab(0); };
    harmonyTabBtn_.onClick = [selectTab] { selectTab(1); };
    noteTabBtn_.onClick    = [selectTab] { selectTab(2); };
    hPresetOffBtn_.onClick   = [this] { applyHarmonyPreset(0); };
    hPresetDblBtn_.onClick   = [this] { applyHarmonyPreset(1); };
    hPresetTriadBtn_.onClick = [this] { applyHarmonyPreset(2); };
    hPresetChoirBtn_.onClick = [this] { applyHarmonyPreset(3); };
    abABtn_.onClick = [this] { recallABSnapshot(0); };
    abBBtn_.onClick = [this] { recallABSnapshot(1); };

    resetNoteBtn_.onClick  = [this] {
        if (selectedNoteId_ < 0) return;
        for (auto& n : cachedData_.notes) {
            if (n.id == selectedNoteId_) {
                pushUndoSnapshot();
                n.targetMidi = n.originalMidi;
                n.vibratoScale = 1.0f;
                n.formantShiftSt = 0.0f;
                n.gainDb = 0.0f;
                n.driftFlatten = 0.0f;
                syncNoteInspectorControls();
                applyNotesToControllerAndRender();
                break;
            }
        }
    };

    blobsBtn_.setToggleState(showBlobs_, juce::dontSendNotification);
    curveBtn_.setToggleState(showCurve_, juce::dontSendNotification);
    labelsBtn_.setToggleState(showLabels_, juce::dontSendNotification);

    autoBtn_.onClick = [this] {
        if (auto* ctrl = getSpecialisedController()) {
            if (auto* src = getActiveAudioSource()) {
                pushUndoSnapshot();
                const float corr = processor_.getAPVTS().getRawParameterValue("correction")->load() / 100.0f;
                ctrl->applyAutoCorrection(src, corr, getKeyRoot(), getScaleMode());
                cachedData_ = ctrl->copyAnalyzedSource(src);
                triggerReRenderNow();
                repaint();
            }
        }
    };
    resetBtn_.onClick = [this] {
        if (auto* ctrl = getSpecialisedController()) {
            if (auto* src = getActiveAudioSource()) {
                pushUndoSnapshot();
                ctrl->resetNotes(src);
                cachedData_ = ctrl->copyAnalyzedSource(src);
                triggerReRenderNow();
                repaint();
            }
        }
    };
    undoBtn_.onClick  = [this] { performUndo(); };
    redoBtn_.onClick  = [this] { performRedo(); };
    splitBtn_.onClick = [this] { performSplitSelected(); };
    glueBtn_.onClick  = [this] { performGlueSelected(); };
    blobsBtn_.onClick = [this] { showBlobs_ = blobsBtn_.getToggleState(); repaint(); };
    curveBtn_.onClick = [this] { showCurve_ = curveBtn_.getToggleState(); repaint(); };
    labelsBtn_.onClick = [this] { showLabels_ = labelsBtn_.getToggleState(); repaint(); };
    fitBtn_.onClick = [this] {
        if (cachedData_.durationSec <= 0.1) return;
        isFitAll_ = !isFitAll_;
        if (isFitAll_) {
            viewStartSec_ = 0.0;
            viewSpanSec_ = cachedData_.durationSec;
        } else {
            viewSpanSec_ = std::clamp(cachedData_.durationSec, 3.5, 5.5);
            viewStartSec_ = std::clamp(viewStartSec_, 0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
        }
        fitMidiRangeToNotes();
        repaint();
    };

    styleSlider(pitchShiftSlider_, " st");
    styleSlider(formantShiftSlider_, " st");
    styleSlider(correctionSlider_, " %");
    styleSlider(driftSmoothSlider_, " %");
    styleSlider(transitionMsSlider_, " ms");
    styleSlider(vibratoKeepSlider_, " %");

    styleSlider(hMixSlider_, " %");
    styleSlider(hSpreadSlider_, " %");
    styleSlider(hFormantSlider_, " st");

    // Per-note override sliders (Note tab, persisted in Cubase .cpr v2)
    styleSlider(noteDriftSlider_, " %");
    noteDriftSlider_.setRange(0.0, 100.0, 1.0);
    noteDriftSlider_.setValue(0.0, juce::dontSendNotification);
    styleSlider(noteVibSlider_, " %");
    noteVibSlider_.setRange(0.0, 150.0, 1.0);
    noteVibSlider_.setValue(100.0, juce::dontSendNotification);
    styleSlider(noteFormantSlider_, " st");
    noteFormantSlider_.setRange(-6.0, 6.0, 0.1);
    noteFormantSlider_.setValue(0.0, juce::dontSendNotification);
    styleSlider(noteGainSlider_, " dB");
    noteGainSlider_.setRange(-12.0, 12.0, 0.1);
    noteGainSlider_.setValue(0.0, juce::dontSendNotification);

    noteDriftSlider_.onValueChange   = [this] { applyNoteOverridesFromUI(); };
    noteVibSlider_.onValueChange     = [this] { applyNoteOverridesFromUI(); };
    noteFormantSlider_.onValueChange = [this] { applyNoteOverridesFromUI(); };
    noteGainSlider_.onValueChange    = [this] { applyNoteOverridesFromUI(); };

    for (auto* toggle : { &formantLockToggle_, &bypassToggle_,
                          &hThirdToggle_, &hFifthToggle_, &hOctaveToggle_, &doublerToggle_ }) {
        toggle->setWantsKeyboardFocus(false);
        addAndMakeVisible(*toggle);
    }

    auto& apvts = processor_.getAPVTS();
    keyAttach_          = std::make_unique<ComboBoxAttachment>(apvts, "key_root", keyBox_);
    scaleAttach_        = std::make_unique<ComboBoxAttachment>(apvts, "scale_mode", scaleBox_);
    pitchShiftAttach_   = std::make_unique<SliderAttachment>(apvts, "pitch_shift", pitchShiftSlider_);
    formantShiftAttach_ = std::make_unique<SliderAttachment>(apvts, "formant_shift", formantShiftSlider_);
    correctionAttach_   = std::make_unique<SliderAttachment>(apvts, "correction", correctionSlider_);
    driftSmoothAttach_  = std::make_unique<SliderAttachment>(apvts, "drift_smooth", driftSmoothSlider_);
    transitionMsAttach_ = std::make_unique<SliderAttachment>(apvts, "transition_ms", transitionMsSlider_);
    vibratoKeepAttach_  = std::make_unique<SliderAttachment>(apvts, "vibrato_keep", vibratoKeepSlider_);
    formantLockAttach_  = std::make_unique<ButtonAttachment>(apvts, "formant_lock", formantLockToggle_);
    bypassAttach_       = std::make_unique<ButtonAttachment>(apvts, "bypass", bypassToggle_);

    hThirdAttach_       = std::make_unique<ButtonAttachment>(apvts, "harmony_third", hThirdToggle_);
    hFifthAttach_       = std::make_unique<ButtonAttachment>(apvts, "harmony_fifth", hFifthToggle_);
    hOctaveAttach_      = std::make_unique<ButtonAttachment>(apvts, "harmony_octave", hOctaveToggle_);
    doublerAttach_      = std::make_unique<ButtonAttachment>(apvts, "doubler_on", doublerToggle_);
    hMixAttach_         = std::make_unique<SliderAttachment>(apvts, "harmony_mix", hMixSlider_);
    hSpreadAttach_      = std::make_unique<SliderAttachment>(apvts, "harmony_spread", hSpreadSlider_);
    hFormantAttach_     = std::make_unique<SliderAttachment>(apvts, "harmony_formant", hFormantSlider_);

    lastPitchShiftSt_   = apvts.getRawParameterValue("pitch_shift")->load();
    lastFormantShiftSt_ = apvts.getRawParameterValue("formant_shift")->load();
    lastFormantLock_    = apvts.getRawParameterValue("formant_lock")->load() > 0.5f;
    lastDriftSmooth_    = apvts.getRawParameterValue("drift_smooth")->load() / 100.0f;
    lastTransitionMs_   = apvts.getRawParameterValue("transition_ms")->load();
    lastVibratoKeep_    = apvts.getRawParameterValue("vibrato_keep")->load() / 100.0f;
    lastKeyRoot_        = getKeyRoot();
    lastScaleMode_      = getScaleMode();
    const auto hs       = readHarmonySettings();
    lastHThird_         = hs.third;
    lastHFifth_         = hs.fifth;
    lastHOctave_        = hs.octave;
    lastDoubler_        = hs.doubler;
    lastHMix_           = hs.mix01;
    lastHSpread_        = hs.spread01;
    lastHFormant_       = hs.formantSt;

    updateInspectorTabVisibility();
    updateHistoryButtonStates();

    setSize(1120, 480);
    setResizeLimits(720, 340, 2560, 1440);
    setResizable(true, true);

    refreshFromARA();
    startTimerHz(25);
}

VoxeraAudioProcessorEditor::~VoxeraAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void VoxeraAudioProcessorEditor::styleToolButton(juce::TextButton& btn, bool isToggle) {
    btn.setClickingTogglesState(isToggle);
    btn.setWantsKeyboardFocus(false);
    addAndMakeVisible(btn);
}

void VoxeraAudioProcessorEditor::styleComboBox(juce::ComboBox& box) {
    box.setJustificationType(juce::Justification::centredLeft);
    box.setWantsKeyboardFocus(false);
    addAndMakeVisible(box);
}

void VoxeraAudioProcessorEditor::styleSlider(juce::Slider& slider, const juce::String& suffix) {
    slider.setSliderStyle(juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle(juce::Slider::TextBoxRight, false, 48, 17);
    slider.setTextValueSuffix(suffix);
    slider.setWantsKeyboardFocus(false);
    addAndMakeVisible(slider);
}

int VoxeraAudioProcessorEditor::getKeyRoot() const noexcept {
    if (auto* p = processor_.getAPVTS().getRawParameterValue("key_root")) {
        return std::clamp(static_cast<int>(std::round(p->load())), 0, 11);
    }
    return 0;
}

int VoxeraAudioProcessorEditor::getScaleMode() const noexcept {
    if (auto* p = processor_.getAPVTS().getRawParameterValue("scale_mode")) {
        return std::clamp(static_cast<int>(std::round(p->load())), 0, 2);
    }
    return 0;
}

HarmonySettings VoxeraAudioProcessorEditor::readHarmonySettings() const noexcept {
    HarmonySettings h;
    auto& apvts = processor_.getAPVTS();
    h.third     = apvts.getRawParameterValue("harmony_third")->load() > 0.5f;
    h.fifth     = apvts.getRawParameterValue("harmony_fifth")->load() > 0.5f;
    h.octave    = apvts.getRawParameterValue("harmony_octave")->load() > 0.5f;
    h.doubler   = apvts.getRawParameterValue("doubler_on")->load() > 0.5f;
    h.mix01     = apvts.getRawParameterValue("harmony_mix")->load() / 100.0f;
    h.spread01  = apvts.getRawParameterValue("harmony_spread")->load() / 100.0f;
    h.formantSt = apvts.getRawParameterValue("harmony_formant")->load();
    h.keyRoot   = getKeyRoot();
    h.scaleMode = getScaleMode();
    return h;
}

void VoxeraAudioProcessorEditor::updateInspectorTabVisibility() {
    const bool tuneVis = (inspectorTab_ == 0);
    const bool harmVis = (inspectorTab_ == 1);
    const bool noteVis = (inspectorTab_ == 2);
    for (auto* c : { static_cast<juce::Component*>(&pitchShiftSlider_),
                     static_cast<juce::Component*>(&formantShiftSlider_),
                     static_cast<juce::Component*>(&correctionSlider_),
                     static_cast<juce::Component*>(&driftSmoothSlider_),
                     static_cast<juce::Component*>(&transitionMsSlider_),
                     static_cast<juce::Component*>(&vibratoKeepSlider_),
                     static_cast<juce::Component*>(&formantLockToggle_) }) {
        c->setVisible(tuneVis);
    }
    for (auto* c : { static_cast<juce::Component*>(&hThirdToggle_),
                     static_cast<juce::Component*>(&hFifthToggle_),
                     static_cast<juce::Component*>(&hOctaveToggle_),
                     static_cast<juce::Component*>(&doublerToggle_),
                     static_cast<juce::Component*>(&hMixSlider_),
                     static_cast<juce::Component*>(&hSpreadSlider_),
                     static_cast<juce::Component*>(&hFormantSlider_),
                     static_cast<juce::Component*>(&hPresetOffBtn_),
                     static_cast<juce::Component*>(&hPresetDblBtn_),
                     static_cast<juce::Component*>(&hPresetTriadBtn_),
                     static_cast<juce::Component*>(&hPresetChoirBtn_) }) {
        c->setVisible(harmVis);
    }
    const bool hasSel = (selectedNoteId_ >= 0);
    for (auto* c : { static_cast<juce::Component*>(&noteDriftSlider_),
                     static_cast<juce::Component*>(&noteVibSlider_),
                     static_cast<juce::Component*>(&noteFormantSlider_),
                     static_cast<juce::Component*>(&noteGainSlider_),
                     static_cast<juce::Component*>(&resetNoteBtn_) }) {
        c->setVisible(noteVis);
        c->setEnabled(hasSel);
    }
    // Always keep A/B compare & Bypass pinned across all 3 tabs
    abABtn_.setVisible(true);
    abBBtn_.setVisible(true);
    bypassToggle_.setVisible(true);
}

void VoxeraAudioProcessorEditor::syncNoteInspectorControls() {
    updatingNoteControls_ = true;
    bool found = false;
    for (const auto& n : cachedData_.notes) {
        if (n.id == selectedNoteId_) {
            noteDriftSlider_.setValue(std::round(n.driftFlatten * 100.0f), juce::dontSendNotification);
            noteVibSlider_.setValue(std::round(n.vibratoScale * 100.0f), juce::dontSendNotification);
            noteFormantSlider_.setValue(n.formantShiftSt, juce::dontSendNotification);
            noteGainSlider_.setValue(n.gainDb, juce::dontSendNotification);
            found = true;
            break;
        }
    }
    if (!found) {
        noteDriftSlider_.setValue(0.0, juce::dontSendNotification);
        noteVibSlider_.setValue(100.0, juce::dontSendNotification);
        noteFormantSlider_.setValue(0.0, juce::dontSendNotification);
        noteGainSlider_.setValue(0.0, juce::dontSendNotification);
    }
    for (auto* c : { static_cast<juce::Component*>(&noteDriftSlider_),
                     static_cast<juce::Component*>(&noteVibSlider_),
                     static_cast<juce::Component*>(&noteFormantSlider_),
                     static_cast<juce::Component*>(&noteGainSlider_),
                     static_cast<juce::Component*>(&resetNoteBtn_) }) {
        c->setEnabled(found);
    }
    updatingNoteControls_ = false;
}

void VoxeraAudioProcessorEditor::applyNoteOverridesFromUI() {
    if (updatingNoteControls_ || selectedNoteId_ < 0) return;
    const float driftFlat = static_cast<float>(noteDriftSlider_.getValue()) / 100.0f;
    const float vibScale  = static_cast<float>(noteVibSlider_.getValue()) / 100.0f;
    const float formSt    = static_cast<float>(noteFormantSlider_.getValue());
    const float gainDb    = static_cast<float>(noteGainSlider_.getValue());
    for (auto& n : cachedData_.notes) {
        if (n.id == selectedNoteId_) {
            n.driftFlatten = std::clamp(driftFlat, 0.0f, 1.0f);
            n.vibratoScale = std::clamp(vibScale, 0.0f, 1.5f);
            n.formantShiftSt = std::clamp(formSt, -6.0f, 6.0f);
            n.gainDb = std::clamp(gainDb, -12.0f, 12.0f);
            if (auto* ctrl = getSpecialisedController()) {
                if (auto* src = getActiveAudioSource()) {
                    ctrl->setNoteOverrides(src, n.id, n.vibratoScale, n.formantShiftSt, n.gainDb, n.driftFlatten);
                }
            }
            scheduleReRender();
            repaint();
            return;
        }
    }
}

void VoxeraAudioProcessorEditor::applyHarmonyPreset(int presetIdx) {
    auto setBool = [this](const char* id, bool val) {
        if (auto* p = processor_.getAPVTS().getParameter(id))
            p->setValueNotifyingHost(val ? 1.0f : 0.0f);
    };
    auto setFloat = [this](const char* id, float rawVal) {
        if (auto* p = processor_.getAPVTS().getParameter(id))
            p->setValueNotifyingHost(p->convertTo0to1(rawVal));
    };
    switch (presetIdx) {
        case 0: // Off
            setBool("harmony_third", false);
            setBool("harmony_fifth", false);
            setBool("harmony_octave", false);
            setBool("doubler_on", false);
            break;
        case 1: // Wide Dbl
            setBool("harmony_third", false);
            setBool("harmony_fifth", false);
            setBool("harmony_octave", false);
            setBool("doubler_on", true);
            setFloat("harmony_mix", 34.0f);
            setFloat("harmony_spread", 85.0f);
            setFloat("harmony_formant", 0.3f);
            break;
        case 2: // 3rd + 5th
            setBool("harmony_third", true);
            setBool("harmony_fifth", true);
            setBool("harmony_octave", false);
            setBool("doubler_on", false);
            setFloat("harmony_mix", 36.0f);
            setFloat("harmony_spread", 72.0f);
            setFloat("harmony_formant", 0.0f);
            break;
        case 3: // Choir
            setBool("harmony_third", true);
            setBool("harmony_fifth", true);
            setBool("harmony_octave", true);
            setBool("doubler_on", true);
            setFloat("harmony_mix", 42.0f);
            setFloat("harmony_spread", 90.0f);
            setFloat("harmony_formant", -0.4f);
            break;
        default:
            break;
    }
    fitMidiRangeToNotes();
    scheduleReRender();
    repaint();
}

void VoxeraAudioProcessorEditor::captureABSnapshot(int slot) {
    if (slot < 0 || slot > 1) return;
    abSnapshots_[slot].valid = true;
    abSnapshots_[slot].apvtsState = processor_.getAPVTS().copyState();
    abSnapshots_[slot].notes = cachedData_.notes;
}

void VoxeraAudioProcessorEditor::recallABSnapshot(int slot) {
    if (slot < 0 || slot > 1) return;
    if (slot == activeABSlot_) {
        abABtn_.setToggleState(activeABSlot_ == 0, juce::dontSendNotification);
        abBBtn_.setToggleState(activeABSlot_ == 1, juce::dontSendNotification);
        return;
    }
    // Save current active slot before switching
    captureABSnapshot(activeABSlot_);
    activeABSlot_ = slot;
    abABtn_.setToggleState(slot == 0, juce::dontSendNotification);
    abBBtn_.setToggleState(slot == 1, juce::dontSendNotification);

    if (!abSnapshots_[slot].valid) {
        // Initialize new slot from current state so user can tweak B independently
        captureABSnapshot(slot);
        repaint();
        return;
    }
    processor_.getAPVTS().replaceState(abSnapshots_[slot].apvtsState.createCopy());
    if (!abSnapshots_[slot].notes.empty()) {
        cachedData_.notes = abSnapshots_[slot].notes;
        syncNoteInspectorControls();
        applyNotesToControllerAndRender();
    } else {
        scheduleReRender();
    }
    fitMidiRangeToNotes();
    repaint();
}

void VoxeraAudioProcessorEditor::pushUndoSnapshot() {
    if (cachedData_.notes.empty()) return;
    undoStack_.push_back(cachedData_.notes);
    if (undoStack_.size() > 40) undoStack_.pop_front();
    redoStack_.clear();
    updateHistoryButtonStates();
}

void VoxeraAudioProcessorEditor::updateHistoryButtonStates() {
    undoBtn_.setEnabled(!undoStack_.empty());
    redoBtn_.setEnabled(!redoStack_.empty());
    const bool hasSel = (selectedNoteId_ >= 0);
    splitBtn_.setEnabled(hasSel);
    glueBtn_.setEnabled(hasSel && cachedData_.notes.size() >= 2);
}

void VoxeraAudioProcessorEditor::applyNotesToControllerAndRender() {
    if (auto* ctrl = getSpecialisedController()) {
        if (auto* src = getActiveAudioSource()) {
            ctrl->replaceNotes(src, cachedData_.notes);
        }
    }
    updateHistoryButtonStates();
    triggerReRenderNow();
    repaint();
}

void VoxeraAudioProcessorEditor::performUndo() {
    if (undoStack_.empty()) return;
    redoStack_.push_back(cachedData_.notes);
    if (redoStack_.size() > 40) redoStack_.pop_front();
    cachedData_.notes = undoStack_.back();
    undoStack_.pop_back();
    applyNotesToControllerAndRender();
}

void VoxeraAudioProcessorEditor::performRedo() {
    if (redoStack_.empty()) return;
    undoStack_.push_back(cachedData_.notes);
    if (undoStack_.size() > 40) undoStack_.pop_front();
    cachedData_.notes = redoStack_.back();
    redoStack_.pop_back();
    applyNotesToControllerAndRender();
}

void VoxeraAudioProcessorEditor::performSplitSelected() {
    if (selectedNoteId_ < 0 || cachedData_.notes.empty()) return;
    int idx = -1;
    int maxId = 0;
    for (int i = 0; i < static_cast<int>(cachedData_.notes.size()); ++i) {
        maxId = std::max(maxId, cachedData_.notes[static_cast<size_t>(i)].id);
        if (cachedData_.notes[static_cast<size_t>(i)].id == selectedNoteId_) idx = i;
    }
    if (idx < 0) return;

    const auto orig = cachedData_.notes[static_cast<size_t>(idx)];
    const double dur = orig.endSec - orig.startSec;
    if (dur < 0.14) return;

    double splitT = orig.startSec + dur * 0.5;
    if (playheadSec_ > orig.startSec + 0.06 && playheadSec_ < orig.endSec - 0.06) {
        splitT = playheadSec_;
    }

    pushUndoSnapshot();

    auto left = orig;
    left.endSec = splitT;
    left.contour.clear();

    auto right = orig;
    right.id = maxId + 1;
    right.startSec = splitT;
    right.contour.clear();

    for (const auto& pt : orig.contour) {
        if (pt.timeSec < splitT) left.contour.push_back(pt);
        else right.contour.push_back(pt);
    }

    auto calcMedian = [](const std::vector<voxera::dsp::PitchFrame>& c, float fallback) {
        std::vector<float> vals;
        for (const auto& p : c) if (p.voiced) vals.push_back(p.midiPitch);
        if (vals.empty()) return fallback;
        std::sort(vals.begin(), vals.end());
        return vals[vals.size() / 2];
    };
    const float shift = orig.targetMidi - orig.originalMidi;
    left.originalMidi = calcMedian(left.contour, orig.originalMidi);
    left.targetMidi = std::clamp(left.originalMidi + shift, 36.0f, 88.0f);
    right.originalMidi = calcMedian(right.contour, orig.originalMidi);
    right.targetMidi = std::clamp(right.originalMidi + shift, 36.0f, 88.0f);

    cachedData_.notes[static_cast<size_t>(idx)] = std::move(left);
    cachedData_.notes.insert(cachedData_.notes.begin() + idx + 1, std::move(right));
    applyNotesToControllerAndRender();
}

void VoxeraAudioProcessorEditor::performGlueSelected() {
    if (selectedNoteId_ < 0 || cachedData_.notes.size() < 2) return;
    int idx = -1;
    for (int i = 0; i < static_cast<int>(cachedData_.notes.size()); ++i) {
        if (cachedData_.notes[static_cast<size_t>(i)].id == selectedNoteId_) { idx = i; break; }
    }
    if (idx < 0) return;

    int neighborIdx = -1;
    double bestGap = 1e9;
    if (idx + 1 < static_cast<int>(cachedData_.notes.size())) {
        const double gap = std::abs(cachedData_.notes[static_cast<size_t>(idx + 1)].startSec -
                                    cachedData_.notes[static_cast<size_t>(idx)].endSec);
        if (gap < bestGap) { bestGap = gap; neighborIdx = idx + 1; }
    }
    if (idx - 1 >= 0) {
        const double gap = std::abs(cachedData_.notes[static_cast<size_t>(idx)].startSec -
                                    cachedData_.notes[static_cast<size_t>(idx - 1)].endSec);
        if (gap < bestGap) { bestGap = gap; neighborIdx = idx - 1; }
    }
    if (neighborIdx < 0 || bestGap > 0.35) return;

    const int firstIdx = std::min(idx, neighborIdx);
    const int secondIdx = std::max(idx, neighborIdx);
    pushUndoSnapshot();

    auto merged = cachedData_.notes[static_cast<size_t>(firstIdx)];
    const auto& next = cachedData_.notes[static_cast<size_t>(secondIdx)];
    const double d1 = std::max(0.01, merged.endSec - merged.startSec);
    const double d2 = std::max(0.01, next.endSec - next.startSec);
    merged.endSec = std::max(merged.endSec, next.endSec);
    merged.originalMidi = static_cast<float>((merged.originalMidi * d1 + next.originalMidi * d2) / (d1 + d2));
    merged.targetMidi   = static_cast<float>((merged.targetMidi * d1 + next.targetMidi * d2) / (d1 + d2));
    merged.isUnvoiced   = merged.isUnvoiced && next.isUnvoiced;
    merged.contour.insert(merged.contour.end(), next.contour.begin(), next.contour.end());
    std::sort(merged.contour.begin(), merged.contour.end(),
              [](const voxera::dsp::PitchFrame& a, const voxera::dsp::PitchFrame& b) {
                  return a.timeSec < b.timeSec;
              });

    selectedNoteId_ = merged.id;
    cachedData_.notes[static_cast<size_t>(firstIdx)] = std::move(merged);
    cachedData_.notes.erase(cachedData_.notes.begin() + secondIdx);
    applyNotesToControllerAndRender();
}

void VoxeraAudioProcessorEditor::resetSelectedNote() {
    if (selectedNoteId_ < 0) return;
    for (auto& n : cachedData_.notes) {
        if (n.id == selectedNoteId_) {
            if (std::abs(n.targetMidi - n.originalMidi) < 0.005f) return;
            pushUndoSnapshot();
            n.targetMidi = n.originalMidi;
            if (auto* ctrl = getSpecialisedController()) {
                if (auto* src = getActiveAudioSource()) {
                    ctrl->setNoteTargetMidi(src, n.id, n.targetMidi);
                }
            }
            triggerReRenderNow();
            repaint();
            return;
        }
    }
}

void VoxeraAudioProcessorEditor::nudgeSelectedNote(float deltaSemitones) {
    if (selectedNoteId_ < 0) return;
    for (auto& n : cachedData_.notes) {
        if (n.id == selectedNoteId_) {
            pushUndoSnapshot();
            n.targetMidi = std::clamp(n.targetMidi + deltaSemitones, 36.0f, 88.0f);
            if (auto* ctrl = getSpecialisedController()) {
                if (auto* src = getActiveAudioSource()) {
                    ctrl->setNoteTargetMidi(src, n.id, n.targetMidi);
                }
            }
            triggerReRenderNow();
            repaint();
            return;
        }
    }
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
        minMidi_ = 52.0f;
        maxMidi_ = 68.0f;
        return;
    }
    std::vector<float> vals;
    vals.reserve(cachedData_.notes.size());
    for (const auto& n : cachedData_.notes) {
        if (!n.isUnvoiced) vals.push_back(n.targetMidi);
    }
    if (vals.empty()) {
        minMidi_ = 52.0f;
        maxMidi_ = 68.0f;
        return;
    }

    std::sort(vals.begin(), vals.end());
    const size_t iLo = static_cast<size_t>(std::floor(static_cast<double>(vals.size() - 1) * 0.10));
    const size_t iHi = static_cast<size_t>(std::ceil(static_cast<double>(vals.size() - 1) * 0.90));
    const float pLo = vals[iLo];
    const float pHi = vals[iHi];
    // Auto-pad vertical pitch window when Harmony voices are ON so ribbons NEVER clip!
    const auto hs = readHarmonySettings();
    const float extraTop = hs.fifth ? 7.5f : (hs.third ? 4.5f : 0.0f);
    const float extraBot = hs.octave ? 11.5f : 0.0f;
    const float adjLo = pLo - extraBot;
    const float adjHi = pHi + extraTop;
    const float mid = 0.5f * (adjLo + adjHi);
    const float paddedSpan = std::clamp((adjHi - adjLo) + 5.0f, 12.0f, 28.0f);

    minMidi_ = std::max(36.0f, std::floor(mid - paddedSpan * 0.5f));
    maxMidi_ = std::min(88.0f, std::ceil(mid + paddedSpan * 0.5f));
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
        if (sourceChanged) {
            undoStack_.clear();
            redoStack_.clear();
            selectedNoteId_ = -1;
        }
        updateHistoryButtonStates();
        if (!cachedData_.notes.empty()) {
            viewStartSec_ = std::max(0.0, cachedData_.notes.front().startSec - 0.35);
            viewSpanSec_ = std::clamp(cachedData_.durationSec, 3.5, 5.5);
            isFitAll_ = false;
            fitMidiRangeToNotes();
            scheduleReRender();
        }
        repaint();
    }
}

void VoxeraAudioProcessorEditor::scheduleReRender() {
    renderDirty_ = true;
    renderCooldownTicks_ = 3; // ~120ms debounce so slider drags stay buttery smooth
}

void VoxeraAudioProcessorEditor::triggerReRenderNow() {
    renderDirty_ = false;
    renderCooldownTicks_ = 0;
    auto* ctrl = getSpecialisedController();
    auto* src = getActiveAudioSource();
    if (ctrl == nullptr || src == nullptr) return;
    auto& apvts = processor_.getAPVTS();
    const float pShift  = apvts.getRawParameterValue("pitch_shift")->load();
    const float fShift  = apvts.getRawParameterValue("formant_shift")->load();
    const bool  fLock   = apvts.getRawParameterValue("formant_lock")->load() > 0.5f;
    const float drift01 = apvts.getRawParameterValue("drift_smooth")->load() / 100.0f;
    const float transMs = apvts.getRawParameterValue("transition_ms")->load();
    const float vibKeep = apvts.getRawParameterValue("vibrato_keep")->load() / 100.0f;
    const auto hs       = readHarmonySettings();
    lastPitchShiftSt_   = pShift;
    lastFormantShiftSt_ = fShift;
    lastFormantLock_    = fLock;
    lastDriftSmooth_    = drift01;
    lastTransitionMs_   = transMs;
    lastVibratoKeep_    = vibKeep;
    lastHThird_         = hs.third;
    lastHFifth_         = hs.fifth;
    lastHOctave_        = hs.octave;
    lastDoubler_        = hs.doubler;
    lastHMix_           = hs.mix01;
    lastHSpread_        = hs.spread01;
    lastHFormant_       = hs.formantSt;
    ctrl->reRenderSource(src, pShift, fShift, fLock, drift01, transMs, vibKeep, hs);
}

void VoxeraAudioProcessorEditor::timerCallback() {
    bool needsRepaint = false;

    if (++araPollTick_ >= 6) {
        araPollTick_ = 0;
        if (draggingNoteId_ < 0 && !draggingMinimap_ && !draggingRuler_) {
            refreshFromARA();
        }
        if (auto* ctrl = getSpecialisedController()) {
            ctrl->collectGarbageSnapshots();
        }
    }

    auto& apvts = processor_.getAPVTS();
    const float pShift  = apvts.getRawParameterValue("pitch_shift")->load();
    const float fShift  = apvts.getRawParameterValue("formant_shift")->load();
    const bool  fLock   = apvts.getRawParameterValue("formant_lock")->load() > 0.5f;
    const float drift01 = apvts.getRawParameterValue("drift_smooth")->load() / 100.0f;
    const float transMs = apvts.getRawParameterValue("transition_ms")->load();
    const float vibKeep = apvts.getRawParameterValue("vibrato_keep")->load() / 100.0f;
    const int keyRoot   = getKeyRoot();
    const int scaleMode = getScaleMode();
    const auto hs       = readHarmonySettings();

    if (keyRoot != lastKeyRoot_ || scaleMode != lastScaleMode_) {
        lastKeyRoot_ = keyRoot;
        lastScaleMode_ = scaleMode;
        needsRepaint = true;
        if (hs.anyActive()) scheduleReRender();
    }

    const bool harmRangeChanged = (hs.third != lastHThird_ || hs.fifth != lastHFifth_ ||
                                   hs.octave != lastHOctave_);
    const bool harmonyChanged = (harmRangeChanged || hs.doubler != lastDoubler_ ||
                                 std::abs(hs.mix01 - lastHMix_) > 0.008f ||
                                 std::abs(hs.spread01 - lastHSpread_) > 0.008f ||
                                 std::abs(hs.formantSt - lastHFormant_) > 0.04f);

    if (harmonyChanged ||
        std::abs(pShift - lastPitchShiftSt_) > 0.02f ||
        std::abs(fShift - lastFormantShiftSt_) > 0.02f ||
        fLock != lastFormantLock_ ||
        std::abs(drift01 - lastDriftSmooth_) > 0.008f ||
        std::abs(transMs - lastTransitionMs_) > 0.8f ||
        std::abs(vibKeep - lastVibratoKeep_) > 0.008f) {
        const bool curveChanged = (harmonyChanged ||
                                   std::abs(drift01 - lastDriftSmooth_) > 0.008f ||
                                   std::abs(vibKeep - lastVibratoKeep_) > 0.008f);
        lastPitchShiftSt_   = pShift;
        lastFormantShiftSt_ = fShift;
        lastFormantLock_    = fLock;
        lastDriftSmooth_    = drift01;
        lastTransitionMs_   = transMs;
        lastVibratoKeep_    = vibKeep;
        lastHThird_         = hs.third;
        lastHFifth_         = hs.fifth;
        lastHOctave_        = hs.octave;
        lastDoubler_        = hs.doubler;
        lastHMix_           = hs.mix01;
        lastHSpread_        = hs.spread01;
        lastHFormant_       = hs.formantSt;
        if (harmRangeChanged) fitMidiRangeToNotes();
        if (curveChanged) needsRepaint = true;
        scheduleReRender();
    }

    if (renderDirty_) {
        if (--renderCooldownTicks_ <= 0) {
            triggerReRenderNow();
        }
    }

    if (auto* ctrl = getSpecialisedController()) {
        const double ph = ctrl->getLastPlaybackTimeSec();
        const bool pl = ctrl->getLastIsPlaying();
        if (std::abs(ph - playheadSec_) > 0.008 || pl != isPlaying_) {
            playheadSec_ = ph;
            isPlaying_ = pl;
            if (isPlaying_ && cachedData_.durationSec > 0.5 && !draggingMinimap_) {
                if (playheadSec_ > viewStartSec_ + viewSpanSec_ * 0.94 || playheadSec_ < viewStartSec_) {
                    viewStartSec_ = std::clamp(playheadSec_ - viewSpanSec_ * 0.12,
                                               0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
                }
            }
            needsRepaint = true;
        }
    }

    if (needsRepaint) repaint();
}

VoxeraAudioProcessorEditor::LayoutMetrics VoxeraAudioProcessorEditor::computeMetrics() const noexcept {
    LayoutMetrics m;
    const int w = getWidth();
    const int h = getHeight();
    m.topBarH = 38;
    m.rulerH = 26;
    m.keyRailW = 54;
    m.inspectorW = juce::jlimit(224, 262, w / 4);
    m.minimapH = (h < 390) ? 42 : 54;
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

    const bool bypassOn = processor_.getAPVTS().getRawParameterValue("bypass")->load() > 0.5f;
    const float rowH = static_cast<float>(m.gridH) / std::max(1.0f, maxMidi_ - minMidi_);
    const float halfH = std::max(9.0f, rowH * 0.54f);
    for (const auto& n : cachedData_.notes) {
        if (n.isUnvoiced) continue;
        const float x1 = timeToX(n.startSec, m);
        const float x2 = timeToX(n.endSec, m);
        const float y = midiToY(bypassOn ? n.originalMidi : n.targetMidi, m);
        if (static_cast<float>(pos.x) >= x1 && static_cast<float>(pos.x) <= std::max(x1 + 8.0f, x2) &&
            std::abs(static_cast<float>(pos.y) - y) <= halfH) {
            return n.id;
        }
    }
    return -1;
}

void VoxeraAudioProcessorEditor::mouseMove(const juce::MouseEvent& e) {
    const auto m = computeMetrics();
    const auto pos = e.getPosition();
    const int hit = hitTestNoteId(pos);
    int keyHover = -1;
    if (pos.y >= m.gridY && pos.y <= m.gridY + m.gridH && pos.x < m.gridX + m.gridW) {
        keyHover = static_cast<int>(std::round(yToMidi(static_cast<float>(pos.y), m)));
    }

    int hudHover = -1;
    if (noteHudNoteId_ >= 0 && noteHudRect_.contains(pos.toFloat())) {
        const float relX = static_cast<float>(pos.x) - noteHudRect_.getX();
        const float segW = noteHudRect_.getWidth() / 3.0f;
        hudHover = std::clamp(static_cast<int>(relX / std::max(1.0f, segW)), 0, 2);
    }

    if (hudHover >= 0) {
        setMouseCursor(juce::MouseCursor::PointingHandCursor);
    } else if (hit >= 0) {
        setMouseCursor(juce::MouseCursor::UpDownResizeCursor);
    } else if (pos.y >= m.minimapY && pos.x < m.gridX + m.gridW) {
        setMouseCursor(juce::MouseCursor::PointingHandCursor);
    } else {
        setMouseCursor(juce::MouseCursor::NormalCursor);
    }

    if (hit != hoveredNoteId_ || keyHover != hoveredMidiKey_ || hudHover != hoveredHudBtn_) {
        hoveredNoteId_ = hit;
        hoveredMidiKey_ = keyHover;
        hoveredHudBtn_ = hudHover;
        repaint();
    }
}

void VoxeraAudioProcessorEditor::mouseExit(const juce::MouseEvent&) {
    if (hoveredNoteId_ != -1 || hoveredMidiKey_ != -1 || hoveredHudBtn_ != -1) {
        hoveredNoteId_ = -1;
        hoveredMidiKey_ = -1;
        hoveredHudBtn_ = -1;
        repaint();
    }
}

void VoxeraAudioProcessorEditor::mouseDown(const juce::MouseEvent& e) {
    grabKeyboardFocus();
    const auto m = computeMetrics();
    const auto pos = e.getPosition();

    // Floating selected-note quick HUD click handling (Snap | Flat | Rst)
    if (noteHudNoteId_ >= 0 && noteHudNoteId_ == selectedNoteId_ && noteHudRect_.contains(pos.toFloat())) {
        const float relX = static_cast<float>(pos.x) - noteHudRect_.getX();
        const int btn = std::clamp(static_cast<int>(relX / std::max(1.0f, noteHudRect_.getWidth() / 3.0f)), 0, 2);
        if (btn == 2) {
            resetSelectedNote();
            return;
        }
        for (auto& n : cachedData_.notes) {
            if (n.id == selectedNoteId_) {
                pushUndoSnapshot();
                if (btn == 0) {
                    const int sm = getScaleMode();
                    n.targetMidi = (sm > 0)
                                       ? VoxeraARADocumentController::snapMidiToScale(n.targetMidi, getKeyRoot(), sm)
                                       : std::round(n.targetMidi);
                } else {
                    n.driftFlatten = (n.driftFlatten > 0.4f) ? 0.0f : 0.85f;
                }
                syncNoteInspectorControls();
                applyNotesToControllerAndRender();
                repaint();
                return;
            }
        }
    }

    // Minimap jump
    if (pos.y >= m.minimapY && pos.x < m.gridX + m.gridW && cachedData_.durationSec > 0.1) {
        draggingMinimap_ = true;
        const double frac = std::clamp(static_cast<double>(pos.x) / std::max(1, m.gridX + m.gridW), 0.0, 1.0);
        viewStartSec_ = std::clamp(frac * cachedData_.durationSec - viewSpanSec_ * 0.5,
                                   0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
        repaint();
        return;
    }

    // Ruler click seeks local playhead preview (super handy for Split at playhead!)
    if (pos.y >= m.topBarH && pos.y < m.gridY && pos.x >= m.gridX && pos.x < m.gridX + m.gridW &&
        cachedData_.durationSec > 0.05) {
        draggingRuler_ = true;
        playheadSec_ = std::clamp(xToTime(static_cast<float>(pos.x), m), 0.0, cachedData_.durationSec);
        repaint();
        return;
    }

    const int hit = hitTestNoteId(pos);
    selectedNoteId_ = hit;
    syncNoteInspectorControls();
    updateHistoryButtonStates();

    // Right-click a note resets just that note
    if (hit >= 0 && e.mods.isPopupMenu()) {
        resetSelectedNote();
        return;
    }

    if (hit >= 0) {
        for (const auto& n : cachedData_.notes) {
            if (n.id == hit) {
                draggingNoteId_ = hit;
                dragPushedUndo_ = false;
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

    if (draggingRuler_ && cachedData_.durationSec > 0.05) {
        playheadSec_ = std::clamp(xToTime(static_cast<float>(pos.x), m), 0.0, cachedData_.durationSec);
        repaint();
        return;
    }

    if (draggingMinimap_ && cachedData_.durationSec > 0.1) {
        const double frac = std::clamp(static_cast<double>(pos.x) / std::max(1, m.gridX + m.gridW), 0.0, 1.0);
        viewStartSec_ = std::clamp(frac * cachedData_.durationSec - viewSpanSec_ * 0.5,
                                   0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
        repaint();
        return;
    }

    if (draggingNoteId_ >= 0) {
        const float dy = dragStartY_ - static_cast<float>(pos.y);
        if (!dragPushedUndo_ && std::abs(dy) >= 2.0f) {
            pushUndoSnapshot();
            dragPushedUndo_ = true;
        }
        const float midiPerPx = std::max(1.0f, maxMidi_ - minMidi_) / std::max(1.0f, static_cast<float>(m.gridH));
        const float scale = e.mods.isShiftDown() ? 0.25f : 1.0f;
        float nextMidi = std::clamp(dragStartTargetMidi_ + dy * midiPerPx * scale, 36.0f, 88.0f);
        if (!e.mods.isShiftDown() && !e.mods.isAltDown()) {
            const int sm = getScaleMode();
            nextMidi = (sm > 0)
                           ? VoxeraARADocumentController::snapMidiToScale(nextMidi, getKeyRoot(), sm)
                           : std::round(nextMidi);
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
    if (draggingNoteId_ >= 0 && dragPushedUndo_) {
        triggerReRenderNow();
    }
    draggingNoteId_ = -1;
    dragPushedUndo_ = false;
    draggingMinimap_ = false;
    draggingRuler_ = false;
}

void VoxeraAudioProcessorEditor::mouseDoubleClick(const juce::MouseEvent& e) {
    const int hit = hitTestNoteId(e.getPosition());
    if (hit < 0) return;
    for (auto& n : cachedData_.notes) {
        if (n.id == hit) {
            pushUndoSnapshot();
            n.targetMidi = VoxeraARADocumentController::snapMidiToScale(n.originalMidi, getKeyRoot(), getScaleMode());
            if (auto* ctrl = getSpecialisedController()) {
                if (auto* src = getActiveAudioSource()) {
                    ctrl->setNoteTargetMidi(src, hit, n.targetMidi);
                }
            }
            triggerReRenderNow();
            break;
        }
    }
    repaint();
}

void VoxeraAudioProcessorEditor::mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) {
    if (e.mods.isAltDown()) {
        // Vertical pitch zoom around center
        const float center = 0.5f * (minMidi_ + maxMidi_);
        const float span = std::clamp((maxMidi_ - minMidi_) * ((wheel.deltaY > 0.0f) ? 0.86f : 1.16f), 8.0f, 36.0f);
        minMidi_ = std::max(36.0f, center - span * 0.5f);
        maxMidi_ = std::min(88.0f, center + span * 0.5f);
        repaint();
        return;
    }
    if (e.mods.isShiftDown()) {
        // Vertical pitch scroll
        const float span = maxMidi_ - minMidi_;
        const float shift = wheel.deltaY * 3.0f;
        const float nextLo = std::clamp(minMidi_ + shift, 36.0f, 88.0f - span);
        minMidi_ = nextLo;
        maxMidi_ = nextLo + span;
        repaint();
        return;
    }
    if (cachedData_.durationSec <= 0.1) return;
    if (e.mods.isCtrlDown() || e.mods.isCommandDown()) {
        const float factor = (wheel.deltaY > 0.0f) ? 0.82f : 1.22f;
        viewSpanSec_ = std::clamp(viewSpanSec_ * factor, 1.5, std::max(4.0, cachedData_.durationSec));
        isFitAll_ = (viewSpanSec_ >= cachedData_.durationSec * 0.96);
    } else {
        const double delta = -(wheel.deltaX != 0.0f ? wheel.deltaX : wheel.deltaY) * viewSpanSec_ * 0.42;
        viewStartSec_ = std::clamp(viewStartSec_ + delta, 0.0, std::max(0.0, cachedData_.durationSec - viewSpanSec_));
    }
    repaint();
}

bool VoxeraAudioProcessorEditor::keyPressed(const juce::KeyPress& key) {
    const auto mods = key.getModifiers();
    if (mods.isCommandDown() || mods.isCtrlDown()) {
        if (key.getKeyCode() == 'Z' || key.getKeyCode() == 'z') {
            if (mods.isShiftDown()) performRedo();
            else performUndo();
            return true;
        }
        if (key.getKeyCode() == 'Y' || key.getKeyCode() == 'y') {
            performRedo();
            return true;
        }
    }
    if (key.isKeyCode(juce::KeyPress::upKey)) {
        nudgeSelectedNote(mods.isShiftDown() ? 0.1f : 1.0f);
        return true;
    }
    if (key.isKeyCode(juce::KeyPress::downKey)) {
        nudgeSelectedNote(mods.isShiftDown() ? -0.1f : -1.0f);
        return true;
    }
    if (key.isKeyCode(juce::KeyPress::backspaceKey) || key.isKeyCode(juce::KeyPress::deleteKey)) {
        resetSelectedNote();
        return true;
    }
    if (key.getTextCharacter() == 's' || key.getTextCharacter() == 'S') {
        performSplitSelected();
        return true;
    }
    if (key.getTextCharacter() == 'g' || key.getTextCharacter() == 'G') {
        performGlueSelected();
        return true;
    }
    return false;
}

void VoxeraAudioProcessorEditor::paint(juce::Graphics& g) {
    const int w = getWidth();
    const int h = getHeight();
    const auto m = computeMetrics();
    const bool bypassOn = processor_.getAPVTS().getRawParameterValue("bypass")->load() > 0.5f;
    const float keepFactor = bypassOn ? 1.0f : std::clamp(lastVibratoKeep_ * (1.0f - lastDriftSmooth_ * 0.72f), 0.0f, 1.5f);
    const int keyRoot = getKeyRoot();
    const int scaleMode = getScaleMode();

    // Find MIDI key sounding under Cubase's playhead for live piano-rail glow
    int playheadMidiKey = -1;
    if (playheadSec_ > 0.0 || isPlaying_) {
        for (const auto& n : cachedData_.notes) {
            if (!n.isUnvoiced && playheadSec_ >= n.startSec && playheadSec_ <= n.endSec) {
                playheadMidiKey = static_cast<int>(std::round(bypassOn ? n.originalMidi : n.targetMidi));
                break;
            }
        }
    }
    int selectedMidiKey = -1;
    for (const auto& n : cachedData_.notes) {
        if (n.id == selectedNoteId_) {
            selectedMidiKey = static_cast<int>(std::round(bypassOn ? n.originalMidi : n.targetMidi));
            break;
        }
    }

    // 1. Warm-matte Vovious charcoal base
    g.fillAll(juce::Colour(0xff26242a));

    // 2. Top toolbar (#312F36)
    g.setColour(juce::Colour(0xff312f36));
    g.fillRect(0, 0, w, m.topBarH);
    g.setColour(juce::Colour(0xff141318));
    g.fillRect(0, m.topBarH - 1, w, 1);

    // Brand mark + version
    g.setColour(juce::Colour(0xfff4f4f5));
    g.setFont(juce::FontOptions(13.0f, juce::Font::bold));
    g.drawText(juce::String(juce::CharPointer_UTF8("L\xE1\xBB\xAD" "aTuning v")) + voxera::config::kPluginVersion,
               12, 0, 118, m.topBarH, juce::Justification::left);

    const bool araBound = processor_.isBoundToARA();
    const int noteCount = static_cast<int>(cachedData_.notes.size());
    juce::String statusText;
    juce::Colour statusCol;
    if (!araBound) {
        statusText = "VST3 INSERT";
        statusCol = juce::Colour(0xfff97316);
    } else if (noteCount > 0) {
        statusText = (isPlaying_ ? "ARA 2 PLAY | " : "ARA 2 LIVE | ") + juce::String(noteCount) + " notes";
        statusCol = isPlaying_ ? juce::Colour(0xff34d399) : juce::Colour(0xffa78bfa);
    } else if (araSampleAccessOk_) {
        statusText = "ARA 2 | READY";
        statusCol = juce::Colour(0xff38bdf8);
    } else {
        statusText = "ARA 2 | WAIT AUDIO";
        statusCol = juce::Colour(0xfffbbf24);
    }
    // Recessed Vovious segmented capsule tracks behind logical toolbar groups
    auto drawCapsule = [&](juce::Component& first, juce::Component& last) {
        if (!first.isVisible() || !last.isVisible()) return;
        const float cx = static_cast<float>(first.getX()) - 3.0f;
        const float cw = static_cast<float>(last.getRight() - first.getX()) + 6.0f;
        const float cy = static_cast<float>(first.getY()) - 2.0f;
        const float ch = static_cast<float>(first.getHeight()) + 4.0f;
        g.setColour(juce::Colour(0xff1e1c21));
        g.fillRoundedRectangle(cx, cy, cw, ch, 5.0f);
        g.setColour(juce::Colour(0x14ffffff));
        g.drawRoundedRectangle(cx, cy, cw, ch, 5.0f, 0.8f);
    };
    drawCapsule(keyBox_, detectKeyBtn_.isVisible() ? static_cast<juce::Component&>(detectKeyBtn_) : static_cast<juce::Component&>(scaleBox_));
    if (autoBtn_.isVisible()) {
        juce::Component* lastEdit = glueBtn_.isVisible() ? static_cast<juce::Component*>(&glueBtn_)
                                  : (splitBtn_.isVisible() ? static_cast<juce::Component*>(&splitBtn_)
                                  : (redoBtn_.isVisible() ? static_cast<juce::Component*>(&redoBtn_) : static_cast<juce::Component*>(&resetBtn_)));
        drawCapsule(autoBtn_, *lastEdit);
    }
    if (blobsBtn_.isVisible()) {
        juce::Component* lastView = fitBtn_.isVisible() ? static_cast<juce::Component*>(&fitBtn_)
                                  : (labelsBtn_.isVisible() ? static_cast<juce::Component*>(&labelsBtn_) : static_cast<juce::Component*>(&curveBtn_));
        drawCapsule(blobsBtn_, *lastView);
    }

    const int rightOfToolbar = (fitBtn_.isVisible() ? fitBtn_.getRight() : blobsBtn_.getRight()) + 12;
    const int statusW = (w - m.inspectorW - 12) - rightOfToolbar;
    if (statusW >= 88) {
        g.setColour(statusCol);
        g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        g.drawText(statusText, rightOfToolbar, 0, statusW, m.topBarH, juce::Justification::right);
    }

    // 3. Top Timeline Ruler + Warm Recessed Cycle Groove with Active Clip Indicator
    g.setColour(juce::Colour(0xff2c2a2f));
    g.fillRect(0, m.topBarH, w - m.inspectorW, m.rulerH);
    const float grooveY = static_cast<float>(m.gridY - 9);
    g.setColour(juce::Colour(0xd917151a));
    g.fillRoundedRectangle(static_cast<float>(m.gridX + 2), grooveY,
                           static_cast<float>(std::max(0, m.gridW - 4)), 6.0f, 3.0f);
    if (cachedData_.durationSec > 0.05) {
        const float cx1 = std::max(static_cast<float>(m.gridX + 2), timeToX(0.0, m));
        const float cx2 = std::min(static_cast<float>(m.gridX + m.gridW - 2), timeToX(cachedData_.durationSec, m));
        if (cx2 > cx1 + 4.0f) {
            juce::ColourGradient loopGrad(juce::Colour(0x886366f1), cx1, grooveY,
                                          juce::Colour(0x88c026d3), cx2, grooveY, false);
            g.setGradientFill(loopGrad);
            g.fillRoundedRectangle(cx1, grooveY + 1.0f, cx2 - cx1, 4.0f, 2.0f);
        }
    }

    const double secStep = (viewSpanSec_ <= 4.0) ? 0.5 : (viewSpanSec_ <= 10.0 ? 1.0 : 2.0);
    const double subStep = secStep * 0.5;
    const double firstSub = std::floor(viewStartSec_ / subStep) * subStep;
    g.setFont(juce::FontOptions(9.8f));
    for (double t = firstSub; t <= viewStartSec_ + viewSpanSec_ + subStep; t += subStep) {
        if (t < 0.0) continue;
        const float x = timeToX(t, m);
        if (x < static_cast<float>(m.gridX) || x > static_cast<float>(m.gridX + m.gridW)) continue;
        const bool isMajor = std::abs(std::fmod(t + 1e-4, secStep)) < 0.01;
        if (!isMajor) {
            g.setColour(juce::Colour(0x0cffffff));
            g.drawVerticalLine(static_cast<int>(x), static_cast<float>(m.gridY), static_cast<float>(m.gridY + m.gridH));
            continue;
        }
        const bool isWhole = std::abs(t - std::round(t)) < 0.01;
        g.setColour(isWhole ? juce::Colour(0xfff1f0f5) : juce::Colour(0xff9b98a6));
        g.drawText(juce::String(t, 1) + "s", static_cast<int>(x) + 3, m.topBarH, 42, 16, juce::Justification::centredLeft);
        g.setColour(isWhole ? juce::Colour(0x52000000) : juce::Colour(0x16ffffff));
        g.drawVerticalLine(static_cast<int>(x), static_cast<float>(m.gridY), static_cast<float>(m.gridY + m.gridH));
    }
    g.setColour(juce::Colour(0x8a000000));
    g.fillRect(0, m.gridY - 1, w - m.inspectorW, 1);

    // 4. Warm-Matte Scale-Aware Grid & Sculpted 3D Vovious Piano Key Rail
    g.setColour(juce::Colour(0xff232126));
    g.fillRect(0, m.gridY, m.keyRailW, m.gridH);

    const int loMidi = static_cast<int>(std::floor(minMidi_));
    const int hiMidi = static_cast<int>(std::ceil(maxMidi_));
    const float rowH = static_cast<float>(m.gridH) / std::max(1.0f, maxMidi_ - minMidi_);
    for (int midi = loMidi; midi <= hiMidi; ++midi) {
        const int pc = ((midi % 12) + 12) % 12;
        const bool isBlack = (pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10);
        const bool isRoot = (pc == keyRoot);
        const bool inScale = VoxeraARADocumentController::isMidiInScale(midi, keyRoot, scaleMode);
        const bool isPlayKey = (midi == playheadMidiKey);
        const bool isSelKey = (midi == selectedMidiKey);
        const bool isHoverKey = (midi == hoveredMidiKey_);
        const float yCenter = midiToY(static_cast<float>(midi), m);
        const float yTop = yCenter - rowH * 0.5f;

        // Warm-matte Vovious charcoal row contrast
        juce::Colour rowCol;
        if (scaleMode > 0) {
            if (isRoot)       rowCol = juce::Colour(0xff3c3444);
            else if (inScale) rowCol = juce::Colour(0xff333039);
            else              rowCol = juce::Colour(0xff232127);
        } else {
            rowCol = isBlack ? juce::Colour(0xff26242a) : juce::Colour(0xff312f36);
        }
        g.setColour(rowCol);
        g.fillRect(static_cast<float>(m.gridX), yTop, static_cast<float>(m.gridW), rowH);
        if (isHoverKey) {
            g.setColour(juce::Colour(0x0dffffff));
            g.fillRect(static_cast<float>(m.gridX), yTop, static_cast<float>(m.gridW), rowH);
        }
        g.setColour(pc == 0 ? juce::Colour(0x88000000) : juce::Colour(0x40000000));
        g.drawHorizontalLine(static_cast<int>(yTop), static_cast<float>(m.gridX), static_cast<float>(m.gridX + m.gridW));
        if (pc == 0) {
            g.setColour(juce::Colour(0x18ffffff));
            g.drawHorizontalLine(static_cast<int>(yTop) + 1, static_cast<float>(m.gridX), static_cast<float>(m.gridX + m.gridW));
        }

        // Authentic sculpted 3D matte piano key rail (soft gradient natural bed + beveled obsidian black caps)
        const float kw = isBlack ? static_cast<float>(m.keyRailW - 19) : static_cast<float>(m.keyRailW - 1);
        if (!isBlack) {
            juce::Colour kTop = juce::Colour(0xff424049);
            juce::Colour kBot = juce::Colour(0xff35333b);
            if (isPlayKey)       { kTop = isPlaying_ ? juce::Colour(0xff10b981) : juce::Colour(0xff8b5cf6); kBot = kTop.darker(0.28f); }
            else if (isSelKey)   { kTop = juce::Colour(0xff8b5cf6); kBot = juce::Colour(0xff6d28d9); }
            else if (isHoverKey) { kTop = juce::Colour(0xff524f5b); kBot = juce::Colour(0xff403e47); }
            juce::ColourGradient kg(kTop, 0.0f, yTop, kBot, 0.0f, yTop + rowH, false);
            g.setGradientFill(kg);
            g.fillRect(0.0f, yTop, static_cast<float>(m.keyRailW - 1), rowH);
            g.setColour(juce::Colour(0x18ffffff));
            g.drawHorizontalLine(static_cast<int>(yTop) + 1, 1.0f, static_cast<float>(m.keyRailW - 2));
        } else {
            g.setColour(juce::Colour(0xff312f37));
            g.fillRect(0.0f, yTop, static_cast<float>(m.keyRailW - 1), rowH);
            juce::Colour bkTop = juce::Colour(0xff232127);
            juce::Colour bkBot = juce::Colour(0xff141317);
            if (isPlayKey)       { bkTop = isPlaying_ ? juce::Colour(0xff059669) : juce::Colour(0xff7c3aed); bkBot = bkTop.darker(0.32f); }
            else if (isSelKey)   { bkTop = juce::Colour(0xff7c3aed); bkBot = juce::Colour(0xff5b21b6); }
            else if (isHoverKey) { bkTop = juce::Colour(0xff32303a); bkBot = juce::Colour(0xff212026); }
            juce::ColourGradient bkg(bkTop, 0.0f, yTop, bkBot, kw, yTop + rowH, false);
            g.setGradientFill(bkg);
            g.fillRoundedRectangle(0.0f, yTop + 0.5f, kw, std::max(2.0f, rowH - 1.0f), 2.2f);
            g.setColour(juce::Colour(0x18ffffff));
            g.drawHorizontalLine(static_cast<int>(yTop) + 1, 1.0f, kw - 2.0f);
            g.setColour(juce::Colour(0x88000000));
            g.drawVerticalLine(static_cast<int>(kw), yTop, yTop + rowH);
        }

        if (isRoot && scaleMode > 0) {
            g.setColour(juce::Colour(0xfffb923c));
            g.fillRect(0.0f, yTop + 1.0f, 3.0f, std::max(2.0f, rowH - 2.0f));
        } else if (inScale && scaleMode > 0 && !isBlack && !isSelKey && !isPlayKey) {
            g.setColour(juce::Colour(0x66a78bfa));
            g.fillRect(0.0f, yTop + 2.0f, 2.0f, std::max(2.0f, rowH - 4.0f));
        }
        g.setColour(juce::Colour(0x58000000));
        g.drawHorizontalLine(static_cast<int>(yTop), 0.0f, static_cast<float>(m.keyRailW - 1));

        if (rowH >= 10.0f || pc == 0 || (isRoot && scaleMode > 0) || isSelKey || isPlayKey) {
            const bool activeRoot = (isRoot && scaleMode > 0);
            g.setColour((isSelKey || isPlayKey) ? juce::Colour(0xffffffff)
                        : (activeRoot ? juce::Colour(0xfffb923c)
                                      : (pc == 0 ? juce::Colour(0xfffafaff)
                                                 : (isBlack ? juce::Colour(0xff9c99a8) : juce::Colour(0xffdedce6)))));
            g.setFont(juce::FontOptions(rowH >= 14.0f ? 10.0f : 8.5f,
                                        (pc == 0 || activeRoot || isSelKey || isPlayKey) ? juce::Font::bold : juce::Font::plain));
            g.drawText(midiToNoteLabel(static_cast<float>(midi)),
                       4, static_cast<int>(yTop), m.keyRailW - 9, static_cast<int>(std::max(10.0f, rowH)),
                       juce::Justification::centredRight);
        }
    }
    g.setColour(juce::Colour(0x90000000));
    g.fillRect(m.keyRailW - 1, m.topBarH, 1, m.gridH + m.rulerH);

    // Clip canvas drawing inside grid rect
    g.saveState();
    g.reduceClipRegion(m.gridX, m.gridY, m.gridW, m.gridH);

    // 5. Soft Filled Ghost Vocal Waveform Polygon
    if (cachedData_.waveformPeaks.size() > 2 && cachedData_.durationSec > 0.05) {
        const int nPeaks = static_cast<int>(cachedData_.waveformPeaks.size());
        const float midY = static_cast<float>(m.gridY) + static_cast<float>(m.gridH) * 0.5f;
        const float maxAmp = static_cast<float>(m.gridH) * 0.34f;
        juce::Path wf;
        bool started = false;
        for (int b = 0; b < nPeaks; ++b) {
            const double t = (static_cast<double>(b) / static_cast<double>(nPeaks - 1)) * cachedData_.durationSec;
            const float x = timeToX(t, m);
            if (x < static_cast<float>(m.gridX) - 10.0f || x > static_cast<float>(m.gridX + m.gridW) + 10.0f) continue;
            const float amp = cachedData_.waveformPeaks[static_cast<size_t>(b)] * maxAmp;
            if (!started) { wf.startNewSubPath(x, midY - amp); started = true; }
            else wf.lineTo(x, midY - amp);
        }
        if (started) {
            for (int b = nPeaks - 1; b >= 0; --b) {
                const double t = (static_cast<double>(b) / static_cast<double>(nPeaks - 1)) * cachedData_.durationSec;
                const float x = timeToX(t, m);
                if (x < static_cast<float>(m.gridX) - 10.0f || x > static_cast<float>(m.gridX + m.gridW) + 10.0f) continue;
                const float amp = cachedData_.waveformPeaks[static_cast<size_t>(b)] * maxAmp;
                wf.lineTo(x, midY + amp);
            }
            wf.closeSubPath();
            g.setColour(juce::Colour(0x12ffffff));
            g.fillPath(wf);
        }
    }

    // 5b. Harmony Guide Ribbons (rendered behind lead blobs when 3rd/5th/Octave active)
    const auto harm = readHarmonySettings();
    if (!bypassOn && !cachedData_.notes.empty() && harm.mix01 > 0.01f &&
        (harm.third || harm.fifth || harm.octave)) {
        const float ribbonH = std::clamp(rowH * 0.62f, 9.5f, 14.0f);
        auto drawHarmonyLayer = [&](int degStep, float fixedSemi, juce::Colour baseCol) {
            const float alpha = std::clamp(0.18f + harm.mix01 * 0.30f, 0.16f, 0.48f);
            for (const auto& n : cachedData_.notes) {
                if (n.isUnvoiced) continue;
                const float x1 = timeToX(n.startSec, m);
                const float x2 = timeToX(n.endSec, m);
                const float bw = std::max(6.0f, x2 - x1);
                if (x2 < static_cast<float>(m.gridX) - 10.0f || x1 > static_cast<float>(m.gridX + m.gridW) + 10.0f)
                    continue;
                const float hm = (degStep != 0)
                                     ? VoxeraARADocumentController::diatonicShiftMidi(n.targetMidi, degStep, harm.keyRoot, harm.scaleMode)
                                     : std::clamp(n.targetMidi + fixedSemi, 36.0f, 92.0f);
                const float hy = midiToY(hm, m);
                g.setColour(baseCol.withAlpha(alpha));
                g.fillRoundedRectangle(x1, hy - ribbonH * 0.5f, bw, ribbonH, 3.5f);
                g.setColour(baseCol.withAlpha(std::min(1.0f, alpha + 0.32f)));
                g.drawRoundedRectangle(x1, hy - ribbonH * 0.5f, bw, ribbonH, 3.5f, 0.9f);
                if (bw >= 30.0f) {
                    g.setColour(juce::Colour(0xe8ffffff));
                    g.setFont(juce::FontOptions(8.2f, juce::Font::bold));
                    g.drawText(midiToNoteLabel(hm), static_cast<int>(x1) + 4,
                               static_cast<int>(hy - ribbonH * 0.5f), static_cast<int>(bw) - 6,
                               static_cast<int>(ribbonH), juce::Justification::centredLeft, false);
                }
            }
        };
        if (harm.third)  drawHarmonyLayer(2, 0.0f,   juce::Colour(0xff38bdf8)); // sky cyan 3rd
        if (harm.fifth)  drawHarmonyLayer(4, 0.0f,   juce::Colour(0xff34d399)); // emerald 5th
        if (harm.octave) drawHarmonyLayer(0, -12.0f, juce::Colour(0xff818cf8)); // indigo sub-octave
    }

    // 6. Sculpted Vovious Vibrant Pitch-Warped Organic Blobs + Original Ghost Outline
    if (!cachedData_.notes.empty()) {
        const float baseHalfH = std::max(8.5f, rowH * 0.56f);
        float prevRightEdge = -1e9f;

        for (const auto& n : cachedData_.notes) {
            if (n.isUnvoiced) continue;
            const float x1 = timeToX(n.startSec, m);
            const float x2 = timeToX(n.endSec, m);
            const float bw = std::max(8.0f, x2 - x1);
            if (x2 < static_cast<float>(m.gridX) - 20.0f || x1 > static_cast<float>(m.gridX + m.gridW) + 20.0f) {
                prevRightEdge = x2;
                continue;
            }

            const float displayMidi = bypassOn ? n.originalMidi : n.targetMidi;
            const float yc = midiToY(displayMidi, m);
            const double noteDur = std::max(0.02, n.endSec - n.startSec);
            const bool isSel = (n.id == selectedNoteId_);
            const bool isHover = (n.id == hoveredNoteId_);
            const bool isShortTransient = (noteDur < 0.18 || bw < 36.0f);

            float rmsDev = 0.0f;
            int vCount = 0;
            for (const auto& pt : n.contour) {
                if (!pt.voiced) continue;
                const float d = pt.midiPitch - n.originalMidi;
                rmsDev += d * d;
                ++vCount;
            }
            if (vCount >= 2) rmsDev = std::sqrt(rmsDev / static_cast<float>(vCount));
            const float exprIntensity = std::clamp(rmsDev * 2.1f + (noteDur < 0.16 ? 0.32f : 0.0f), 0.0f, 1.0f);
            const auto col = midiToVoviousColours(displayMidi, exprIntensity);

            // Vovious-style hollow ghost outline at ORIGINAL untuned pitch when note was shifted!
            if (!bypassOn && std::abs(n.targetMidi - n.originalMidi) > 0.08f) {
                const float origY = midiToY(n.originalMidi, m);
                const float ghostH = std::max(10.0f, baseHalfH * 1.45f);
                const juce::Rectangle<float> ghostRect(x1 + 0.5f, origY - ghostH * 0.5f,
                                                       std::max(6.0f, bw - 1.0f), ghostH);
                g.setColour(juce::Colour(0x16ffffff));
                g.fillRoundedRectangle(ghostRect, 4.0f);
                g.setColour(juce::Colour(0x52ffffff));
                float dashes[2] = { 3.5f, 3.0f };
                g.drawDashedLine(juce::Line<float>(x1, origY, x1 + bw, origY), dashes, 2, 1.0f);
                g.drawRoundedRectangle(ghostRect, 4.0f, 0.9f);
                // Subtle vertical shift tether showing how far the note was pulled
                const float cx = x1 + bw * 0.5f;
                g.setColour(juce::Colour(0x45c4b5fd));
                g.drawLine(cx, origY, cx, yc, 1.0f);
            }

            if (showBlobs_) {
                const int samples = std::clamp(static_cast<int>(bw / 5.0f), 12, 48);
                std::vector<juce::Point<float>> topPts;
                std::vector<juce::Point<float>> botPts;
                std::vector<juce::Point<float>> curvePts;
                topPts.reserve(static_cast<size_t>(samples + 1));
                botPts.reserve(static_cast<size_t>(samples + 1));
                curvePts.reserve(static_cast<size_t>(samples + 1));
                float minY = 1e9f, maxY = -1e9f;

                const float noteKeepFactor = std::clamp(keepFactor * n.vibratoScale * (1.0f - n.driftFlatten * 0.85f), 0.0f, 1.5f);
                for (int s = 0; s <= samples; ++s) {
                    const float u = static_cast<float>(s) / static_cast<float>(samples);
                    const float px = x1 + u * bw;

                    float amp = 0.72f;
                    float dev = 0.0f;
                    if (n.contour.size() >= 2) {
                        const float fIdx = u * static_cast<float>(n.contour.size() - 1);
                        const size_t i0 = static_cast<size_t>(std::floor(fIdx));
                        const size_t i1 = std::min(n.contour.size() - 1, i0 + 1);
                        const float frac = fIdx - static_cast<float>(i0);
                        const auto& p0 = n.contour[i0];
                        const auto& p1 = n.contour[i1];
                        amp = p0.rms + (p1.rms - p0.rms) * frac;
                        if (p0.voiced && p1.voiced) {
                            const float localMidi = p0.midiPitch + (p1.midiPitch - p0.midiPitch) * frac;
                            dev = std::clamp((localMidi - n.originalMidi) * noteKeepFactor, -0.85f, 0.85f);
                        } else if (p0.voiced) {
                            dev = std::clamp((p0.midiPitch - n.originalMidi) * noteKeepFactor, -0.85f, 0.85f);
                        }
                    }

                    const float yLocal = midiToY(displayMidi + dev, m);
                    curvePts.push_back({ px, yLocal });
                    // Smooth natural vocal attack/release envelope taper (signature Vovious organic shape)
                    const float endTaper = std::sin(std::clamp(u, 0.0f, 1.0f) * 3.14159265f);
                    const float envShape = 0.72f + 0.28f * std::pow(endTaper, 0.35f);
                    const float centerDist = std::abs(u - 0.5f) * 2.0f;
                    const float flare = isShortTransient
                                            ? (0.56f + 0.50f * std::pow(centerDist, 1.3f))
                                            : ((0.82f + 0.24f * amp) * envShape);
                    const float pad = std::max(4.0f, baseHalfH * flare);
                    const float upperPeak = std::min(yc - pad, yLocal - std::max(3.0f, rowH * 0.14f));
                    const float lowerPeak = std::max(yc + pad, yLocal + std::max(3.0f, rowH * 0.14f));
                    const float ty = yc + (upperPeak - yc) * 0.90f;
                    const float by = yc + (lowerPeak - yc) * 0.90f;
                    topPts.push_back({ px, ty });
                    botPts.push_back({ px, by });
                    minY = std::min(minY, ty);
                    maxY = std::max(maxY, by);
                }

                juce::Path blob;
                blob.startNewSubPath(topPts.front());
                for (size_t i = 1; i < topPts.size(); ++i) blob.lineTo(topPts[i]);
                for (int i = static_cast<int>(botPts.size()) - 1; i >= 0; --i) blob.lineTo(botPts[static_cast<size_t>(i)]);
                blob.closeSubPath();

                if (!bypassOn && harm.doubler && harm.mix01 > 0.01f) {
                    juce::Path haloL = blob;
                    haloL.applyTransform(juce::AffineTransform::translation(-3.0f, 0.0f));
                    juce::Path haloR = blob;
                    haloR.applyTransform(juce::AffineTransform::translation(3.0f, 0.0f));
                    g.setColour(juce::Colour(0x28c084fc));
                    g.strokePath(haloL, juce::PathStrokeType(1.3f));
                    g.strokePath(haloR, juce::PathStrokeType(1.3f));
                }

                if (bypassOn) {
                    juce::ColourGradient grad(juce::Colour(0x8894a3b8), 0.0f, minY,
                                              juce::Colour(0x7452525b), 0.0f, maxY, false);
                    g.setGradientFill(grad);
                } else {
                    const float boost = isHover ? 0.14f : (isSel ? 0.10f : 0.0f);
                    juce::ColourGradient grad(col.top.brighter(boost), 0.0f, minY,
                                              col.bottom.brighter(boost), 0.0f, maxY, false);
                    grad.addColour(0.45, col.mid.brighter(boost));
                    g.setGradientFill(grad);
                }
                g.fillPath(blob);

                // Vovious iconic translucent inner ribbon between pitch center & actual vocal contour
                if (!bypassOn && curvePts.size() >= 2) {
                    juce::Path devFill;
                    devFill.startNewSubPath(curvePts.front().x, yc);
                    for (const auto& pt : curvePts) devFill.lineTo(pt);
                    devFill.lineTo(curvePts.back().x, yc);
                    devFill.closeSubPath();
                    g.setColour(juce::Colour(0x24ffffff));
                    g.fillPath(devFill);
                }

                // Soft glossy upper inner sheen along blob top ridge
                if (!bypassOn && topPts.size() >= 3) {
                    juce::Path sheen;
                    sheen.startNewSubPath(topPts[1].x, topPts[1].y + 1.2f);
                    for (size_t i = 2; i + 1 < topPts.size(); ++i)
                        sheen.lineTo(topPts[i].x, topPts[i].y + 1.2f);
                    g.setColour(juce::Colour(0x36ffffff));
                    g.strokePath(sheen, juce::PathStrokeType(1.1f));
                }

                if (isSel) {
                    g.setColour(juce::Colour(0x50e9d5ff));
                    g.strokePath(blob, juce::PathStrokeType(3.6f));
                    g.setColour(juce::Colour(0xffffffff));
                    g.strokePath(blob, juce::PathStrokeType(1.5f));
                    // Left & right crisp edge trim handles
                    g.fillRoundedRectangle(x1 - 1.0f, yc - 5.0f, 2.2f, 10.0f, 1.0f);
                    g.fillRoundedRectangle(x1 + bw - 1.2f, yc - 5.0f, 2.2f, 10.0f, 1.0f);
                } else if (isHover) {
                    g.setColour(juce::Colour(0xaaffffff));
                    g.strokePath(blob, juce::PathStrokeType(1.25f));
                } else {
                    g.setColour(bypassOn ? juce::Colour(0x50cbd5e1) : juce::Colour(0x45000000));
                    g.strokePath(blob, juce::PathStrokeType(0.85f));
                }

                // Subtle dark vertical divider where adjacent blobs touch
                if (std::abs(x1 - prevRightEdge) < 4.0f) {
                    g.setColour(juce::Colour(0x66000000));
                    g.drawVerticalLine(static_cast<int>(x1), minY + 1.0f, maxY - 1.0f);
                }
                prevRightEdge = x2;

                // Crisp dark horizontal pitch-center line
                g.setColour(juce::Colour(0x58000000));
                g.drawHorizontalLine(static_cast<int>(yc), x1, x1 + bw);

                // Amber micro-diamond badge if note has custom local overrides (Drift/Vib/Formant/Gain)
                const bool hasLocalEdit = (n.driftFlatten > 0.01f ||
                                           std::abs(n.vibratoScale - 1.0f) > 0.02f ||
                                           std::abs(n.formantShiftSt) > 0.05f ||
                                           std::abs(n.gainDb) > 0.1f);
                if (hasLocalEdit && !bypassOn && bw >= 12.0f) {
                    const float dx = x1 + bw - 5.0f;
                    const float dy = minY + 4.0f;
                    juce::Path diamond;
                    diamond.startNewSubPath(dx, dy - 3.2f);
                    diamond.lineTo(dx + 3.2f, dy);
                    diamond.lineTo(dx, dy + 3.2f);
                    diamond.lineTo(dx - 3.2f, dy);
                    diamond.closeSubPath();
                    g.setColour(juce::Colour(0xfffbbf24));
                    g.fillPath(diamond);
                    g.setColour(juce::Colour(0xaa000000));
                    g.strokePath(diamond, juce::PathStrokeType(0.8f));
                }

                // Note name + cents right ABOVE each blob
                if (showLabels_ && bw >= 30.0f) {
                    const int labelY = std::max(m.gridY + 2, static_cast<int>(minY) - 14);
                    const bool outOfScale = (scaleMode > 0 && !bypassOn &&
                                             !VoxeraARADocumentController::isMidiInScale(
                                                 static_cast<int>(std::round(displayMidi)), keyRoot, scaleMode));
                    g.setColour(outOfScale ? juce::Colour(0xfffbbf24) : juce::Colour(0xf2ffffff));
                    g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
                    g.drawText(midiToLabelWithCents(displayMidi),
                               static_cast<int>(x1) + 2, labelY,
                               static_cast<int>(bw) + 12, 13,
                               juce::Justification::centredLeft, false);
                }
            }
        }

        // 7. Continuous Crisp White Pitch Curve (cleanly breaks on unvoiced gaps)
        if (showCurve_) {
            juce::Path pitchLine;
            bool penDown = false;
            double prevT = -10.0;
            for (const auto& n : cachedData_.notes) {
                const float displayMidi = bypassOn ? n.originalMidi : n.targetMidi;
                const float noteKeepFactor = std::clamp(keepFactor * n.vibratoScale * (1.0f - n.driftFlatten * 0.85f), 0.0f, 1.5f);
                for (const auto& pt : n.contour) {
                    if (!pt.voiced) { penDown = false; continue; }
                    if (pt.timeSec - prevT > 0.095) penDown = false;
                    const float mVal = bypassOn
                                           ? pt.midiPitch
                                           : (displayMidi + (pt.midiPitch - n.originalMidi) * noteKeepFactor);
                    const float px = timeToX(pt.timeSec, m);
                    const float py = midiToY(mVal, m);
                    if (!penDown) {
                        pitchLine.startNewSubPath(px, py);
                        penDown = true;
                    } else {
                        pitchLine.lineTo(px, py);
                    }
                    prevT = pt.timeSec;
                }
            }
            if (!pitchLine.isEmpty()) {
                g.setColour(juce::Colour(0x48000000));
                g.strokePath(pitchLine, juce::PathStrokeType(3.1f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
                g.setColour(juce::Colour(0xfaffffff));
                g.strokePath(pitchLine, juce::PathStrokeType(1.65f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
            }
        }
    } else {
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText(araBound
                       ? "Chon Audio Event vocal trong Cubase de tu dong phan tich YIN..."
                       : "Che do VST3 Insert (dung Audio -> Extensions -> LuaTuning cho ARA 2)",
                   m.gridX + 20, m.gridY + m.gridH / 2 - 18, m.gridW - 40, 36,
                   juce::Justification::centred);
    }

    // 7b. Vovious Floating Quick-Action HUD under/above Selected Note (Snap | Flat | Rst)
    noteHudNoteId_ = -1;
    noteHudRect_ = {};
    if (selectedNoteId_ >= 0 && !bypassOn && !cachedData_.notes.empty() && draggingNoteId_ < 0) {
        for (const auto& n : cachedData_.notes) {
            if (n.id == selectedNoteId_ && !n.isUnvoiced) {
                const float x1 = timeToX(n.startSec, m);
                const float x2 = timeToX(n.endSec, m);
                const float bw = std::max(8.0f, x2 - x1);
                if (x2 >= static_cast<float>(m.gridX) && x1 <= static_cast<float>(m.gridX + m.gridW)) {
                    const float yc = midiToY(n.targetMidi, m);
                    const float hudW = 108.0f;
                    const float hudH = 20.0f;
                    float hx = std::clamp(x1 + bw * 0.5f - hudW * 0.5f,
                                          static_cast<float>(m.gridX + 6),
                                          static_cast<float>(m.gridX + m.gridW) - hudW - 6.0f);
                    float hy = yc + std::max(16.0f, rowH * 0.78f);
                    if (hy + hudH > static_cast<float>(m.gridY + m.gridH - 4))
                        hy = std::max(static_cast<float>(m.gridY + 4), yc - std::max(34.0f, rowH * 0.78f + hudH));
                    noteHudRect_ = juce::Rectangle<float>(hx, hy, hudW, hudH);
                    noteHudNoteId_ = n.id;

                    g.setColour(juce::Colour(0xec1d1b22));
                    g.fillRoundedRectangle(noteHudRect_, 5.0f);
                    g.setColour(juce::Colour(0x66c4b5fd));
                    g.drawRoundedRectangle(noteHudRect_, 5.0f, 1.0f);

                    static const char* kHud[3] = { "Snap", "Flat", "Rst" };
                    const float segW = hudW / 3.0f;
                    for (int b = 0; b < 3; ++b) {
                        const juce::Rectangle<float> sr(hx + segW * static_cast<float>(b), hy, segW, hudH);
                        const bool isAct = (b == 1 && n.driftFlatten > 0.4f);
                        if (hoveredHudBtn_ == b || isAct) {
                            g.setColour(isAct ? juce::Colour(0x997c3aed) : juce::Colour(0x44ffffff));
                            g.fillRoundedRectangle(sr.reduced(1.5f), 3.5f);
                        }
                        if (b > 0) {
                            g.setColour(juce::Colour(0x28ffffff));
                            g.fillRect(sr.getX(), hy + 4.0f, 1.0f, hudH - 8.0f);
                        }
                        g.setColour((hoveredHudBtn_ == b || isAct) ? juce::Colour(0xffffffff) : juce::Colour(0xffd4d4dc));
                        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
                        g.drawText(kHud[b], sr.toNearestInt(), juce::Justification::centred);
                    }
                }
                break;
            }
        }
    }

    g.restoreState();

    // 8. Bottom Full-Width Minimap Navigator
    const float mmW = static_cast<float>(w - m.inspectorW);
    g.setColour(juce::Colour(0xff262428));
    g.fillRect(0, m.minimapY, w - m.inspectorW, m.minimapH);
    g.setColour(juce::Colour(0xff111113));
    g.fillRect(0, m.minimapY, w - m.inspectorW, 1);

    if (cachedData_.waveformPeaks.size() > 2 && cachedData_.durationSec > 0.05) {
        const int nPeaks = static_cast<int>(cachedData_.waveformPeaks.size());
        const float mmMidY = static_cast<float>(m.minimapY) + static_cast<float>(m.minimapH) * 0.5f;
        const float mmAmp = static_cast<float>(m.minimapH) * 0.40f;
        juce::Path mwf;
        for (int b = 0; b < nPeaks; ++b) {
            const float x = (static_cast<float>(b) / static_cast<float>(nPeaks - 1)) * mmW;
            const float y = mmMidY - cachedData_.waveformPeaks[static_cast<size_t>(b)] * mmAmp;
            if (b == 0) mwf.startNewSubPath(x, y);
            else mwf.lineTo(x, y);
        }
        for (int b = nPeaks - 1; b >= 0; --b) {
            const float x = (static_cast<float>(b) / static_cast<float>(nPeaks - 1)) * mmW;
            const float y = mmMidY + cachedData_.waveformPeaks[static_cast<size_t>(b)] * mmAmp;
            mwf.lineTo(x, y);
        }
        mwf.closeSubPath();
        g.setColour(juce::Colour(0xff6c6b70));
        g.fillPath(mwf);
    }

    if (!cachedData_.notes.empty() && cachedData_.durationSec > 0.05) {
        for (const auto& n : cachedData_.notes) {
            if (n.isUnvoiced) continue;
            const float mx = static_cast<float>(n.startSec / cachedData_.durationSec) * mmW;
            const float mw = std::max(3.0f, static_cast<float>((n.endSec - n.startSec) / cachedData_.durationSec) * mmW);
            const float displayMidi = bypassOn ? n.originalMidi : n.targetMidi;
            const float normP = std::clamp((maxMidi_ - displayMidi) / std::max(1.0f, maxMidi_ - minMidi_), 0.0f, 1.0f);
            const float my = static_cast<float>(m.minimapY + 6) + normP * static_cast<float>(m.minimapH - 12);
            const float expr = (n.endSec - n.startSec < 0.18) ? 0.35f : 0.0f;
            if (!bypassOn && harm.mix01 > 0.01f && harm.third) {
                const float hm = VoxeraARADocumentController::diatonicShiftMidi(displayMidi, 2, harm.keyRoot, harm.scaleMode);
                const float hNorm = std::clamp((maxMidi_ - hm) / std::max(1.0f, maxMidi_ - minMidi_), 0.0f, 1.0f);
                const float hmy = static_cast<float>(m.minimapY + 6) + hNorm * static_cast<float>(m.minimapH - 12);
                g.setColour(juce::Colour(0x6638bdf8));
                g.fillRoundedRectangle(mx, hmy - 1.5f, mw, 2.5f, 1.0f);
            }
            if (!bypassOn && harm.mix01 > 0.01f && harm.fifth) {
                const float hm = VoxeraARADocumentController::diatonicShiftMidi(displayMidi, 4, harm.keyRoot, harm.scaleMode);
                const float hNorm = std::clamp((maxMidi_ - hm) / std::max(1.0f, maxMidi_ - minMidi_), 0.0f, 1.0f);
                const float hmy = static_cast<float>(m.minimapY + 6) + hNorm * static_cast<float>(m.minimapH - 12);
                g.setColour(juce::Colour(0x6634d399));
                g.fillRoundedRectangle(mx, hmy - 1.5f, mw, 2.5f, 1.0f);
            }
            g.setColour(midiToVoviousColours(displayMidi, expr).solid);
            g.fillRoundedRectangle(mx, my - 2.0f, mw, 4.0f, 2.0f);
        }

        const float vx = static_cast<float>(viewStartSec_ / cachedData_.durationSec) * mmW;
        const float vw = std::clamp(static_cast<float>(viewSpanSec_ / cachedData_.durationSec) * mmW, 20.0f, mmW);
        // Subtle dim overlay OUTSIDE visible viewport lens (pro DAW overview navigator)
        if (vx > 0.5f) {
            g.setColour(juce::Colour(0x5c110f14));
            g.fillRect(0.0f, static_cast<float>(m.minimapY + 1), vx, static_cast<float>(m.minimapH - 2));
        }
        if (vx + vw < mmW - 0.5f) {
            g.setColour(juce::Colour(0x5c110f14));
            g.fillRect(vx + vw, static_cast<float>(m.minimapY + 1), mmW - (vx + vw), static_cast<float>(m.minimapH - 2));
        }
        g.setColour(juce::Colour(0x10ffffff));
        g.fillRoundedRectangle(vx + 1.0f, static_cast<float>(m.minimapY + 2), vw - 2.0f, static_cast<float>(m.minimapH - 4), 4.0f);
        g.setColour(juce::Colour(0xf2f0eff5));
        g.drawRoundedRectangle(vx + 1.0f, static_cast<float>(m.minimapY + 2), vw - 2.0f, static_cast<float>(m.minimapH - 4), 4.0f, 1.6f);
        // Crisp vertical edge grip thumb bars
        g.setColour(juce::Colour(0xdcf0eff5));
        g.fillRoundedRectangle(vx + 0.5f, static_cast<float>(m.minimapY + m.minimapH / 2 - 8), 3.0f, 16.0f, 1.5f);
        g.fillRoundedRectangle(vx + vw - 3.5f, static_cast<float>(m.minimapY + m.minimapH / 2 - 8), 3.0f, 16.0f, 1.5f);

        if (playheadSec_ > 0.0 || isPlaying_) {
            const float pmx = std::clamp(static_cast<float>(playheadSec_ / cachedData_.durationSec) * mmW, 0.0f, mmW);
            g.setColour(isPlaying_ ? juce::Colour(0xff34d399) : juce::Colour(0xd9ffffff));
            g.fillRect(pmx - 0.75f, static_cast<float>(m.minimapY + 1), 1.5f, static_cast<float>(m.minimapH - 2));
        }
    }

    // Live vertical playhead cursor across main grid + ruler triangle head
    if ((playheadSec_ > 0.0 || isPlaying_) && cachedData_.durationSec > 0.05) {
        const float phx = timeToX(playheadSec_, m);
        if (phx >= static_cast<float>(m.gridX) && phx <= static_cast<float>(m.gridX + m.gridW)) {
            g.setColour(isPlaying_ ? juce::Colour(0xff34d399) : juce::Colour(0xf0ffffff));
            g.drawVerticalLine(static_cast<int>(phx), static_cast<float>(m.topBarH + 14), static_cast<float>(m.gridY + m.gridH));
            juce::Path head;
            head.addTriangle(phx - 5.0f, static_cast<float>(m.gridY - 11),
                             phx + 5.0f, static_cast<float>(m.gridY - 11),
                             phx, static_cast<float>(m.gridY - 2));
            g.fillPath(head);
        }
    }

    // 9. Right Structured Inspector Panel
    const int ix = w - m.inspectorW;
    g.setColour(juce::Colour(0xff2b2930));
    g.fillRect(ix, m.topBarH, m.inspectorW, h - m.topBarH);
    g.setColour(juce::Colour(0xff131217));
    g.fillRect(ix, m.topBarH, 1, h - m.topBarH);

    const int compact = (h < 395) ? 1 : 0;
    const int headerY = m.topBarH + (compact ? 6 : 10);
    g.setColour(juce::Colour(0xff9ca3af));
    g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    g.drawText("SESSION", ix + 14, headerY, 64, 13, juce::Justification::left);

    const juce::String dotSep(juce::CharPointer_UTF8(" \xC2\xB7 "));
    juce::String selInfo = keyRootName(keyRoot) + " " + scaleShortName(scaleMode) + dotSep + juce::String(noteCount) + " notes";
    const int infoId = (selectedNoteId_ >= 0) ? selectedNoteId_ : hoveredNoteId_;
    if (infoId >= 0) {
        for (const auto& n : cachedData_.notes) {
            if (n.id == infoId) {
                const float delta = n.targetMidi - n.originalMidi;
                selInfo = midiToLabelWithCents(n.targetMidi);
                if (std::abs(delta) >= 0.05f) {
                    selInfo += " (" + juce::String(delta > 0.0f ? "+" : "") + juce::String(delta, 1) + "st)";
                }
                const bool hasEd = (n.driftFlatten > 0.01f ||
                                    std::abs(n.vibratoScale - 1.0f) > 0.02f ||
                                    std::abs(n.formantShiftSt) > 0.05f ||
                                    std::abs(n.gainDb) > 0.1f);
                selInfo += dotSep + juce::String(n.endSec - n.startSec, 2) + "s";
                if (hasEd) selInfo += " *";
                break;
            }
        }
    }
    g.setColour(infoId >= 0 ? juce::Colour(0xffc4b5fd) : juce::Colour(0xffe4e4e7));
    g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
    g.drawText(selInfo, ix + 68, headerY, m.inspectorW - 82, 13, juce::Justification::right);

    const int tabsY = headerY + (compact ? 17 : 21);
    // Recessed container strip behind Tune | Harmony | Note tabs
    g.setColour(juce::Colour(0xff202024));
    g.fillRoundedRectangle(static_cast<float>(ix + 11), static_cast<float>(tabsY - 1),
                           static_cast<float>(m.inspectorW - 22), 22.0f, 5.0f);

    const int rowsTop = tabsY + 28;
    const int sep1Y = rowsTop - 5;
    g.setColour(juce::Colour(0xff1c1c1f));
    g.fillRect(ix + 12, sep1Y, m.inspectorW - 24, 1);

    const int footerH = 34;
    const int footerY = h - footerH;
    g.setColour(juce::Colour(0xff252529));
    g.fillRect(ix + 1, footerY, m.inspectorW - 1, footerH);
    g.setColour(juce::Colour(0xff18181b));
    g.fillRect(ix + 1, footerY, m.inspectorW - 1, 1);

    // Subtle live/bypass indicator dot in footer next to A/B buttons
    g.setColour(bypassOn ? juce::Colour(0xfff59e0b) : juce::Colour(0xff34d399));
    g.fillEllipse(static_cast<float>(ix + 78), static_cast<float>(footerY + 14), 6.0f, 6.0f);
    g.setColour(bypassOn ? juce::Colour(0xfffbbf24) : juce::Colour(0xff94a3b8));
    g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
    g.drawText(bypassOn ? "BYP" : "LIVE", ix + 87, footerY + 10, 32, 14, juce::Justification::centredLeft);

    if (inspectorTab_ == 0) {
        const int tuneBodyH = std::max(180, footerY - rowsTop - 28);
        const float rowStep = std::clamp(static_cast<float>(tuneBodyH) / 6.0f, 27.0f, 38.0f);
        // Hairline recessed Vovious cards around Pitch/Formant and Correction/Timing sections
        g.setColour(juce::Colour(0xff26242a));
        g.fillRoundedRectangle(static_cast<float>(ix + 9), static_cast<float>(rowsTop - 2),
                               static_cast<float>(m.inspectorW - 18), rowStep * 2.0f - 2.0f, 5.0f);
        g.setColour(juce::Colour(0xff383640));
        g.drawRoundedRectangle(static_cast<float>(ix + 9), static_cast<float>(rowsTop - 2),
                               static_cast<float>(m.inspectorW - 18), rowStep * 2.0f - 2.0f, 5.0f, 0.9f);
        const float card2Y = static_cast<float>(rowsTop) + rowStep * 2.0f - 1.0f;
        const float card2H = std::max(100.0f, rowStep * 4.0f + 1.0f);
        g.setColour(juce::Colour(0xff26242a));
        g.fillRoundedRectangle(static_cast<float>(ix + 9), card2Y,
                               static_cast<float>(m.inspectorW - 18), card2H, 5.0f);
        g.setColour(juce::Colour(0xff383640));
        g.drawRoundedRectangle(static_cast<float>(ix + 9), card2Y,
                               static_cast<float>(m.inspectorW - 18), card2H, 5.0f, 0.9f);

        static const char* kLabels[6] = {
            "Pitch Shift", "Formant Shift", "Correction", "Drift Smooth", "Transition", "Vibrato Keep"
        };
        g.setColour(juce::Colour(0xffd4d4dc));
        g.setFont(juce::FontOptions(9.8f));
        for (int i = 0; i < 6; ++i) {
            const int ly = static_cast<int>(static_cast<float>(rowsTop) + static_cast<float>(i) * rowStep) + 1;
            g.drawText(kLabels[i], ix + 15, ly, m.inspectorW - 30, 12, juce::Justification::left);
        }
    } else if (inspectorTab_ == 1) {
        const int hSlidersTop = rowsTop + 58;
        const float hStep = std::clamp(static_cast<float>(std::max(96, footerY - hSlidersTop - 108)) / 3.0f, 30.0f, 38.0f);
        g.setColour(juce::Colour(0xff1c1c1f));
        g.fillRect(ix + 12, hSlidersTop - 5, m.inspectorW - 24, 1);
        static const char* kHarmLabels[3] = { "Harmony Mix", "Stereo Spread", "Formant Offset" };
        g.setColour(juce::Colour(0xffcbd5e1));
        g.setFont(juce::FontOptions(10.0f));
        for (int i = 0; i < 3; ++i) {
            const int ly = static_cast<int>(static_cast<float>(hSlidersTop) + static_cast<float>(i) * hStep);
            g.drawText(kHarmLabels[i], ix + 14, ly, m.inspectorW - 28, 13, juce::Justification::left);
        }

        const int presetsLabelY = static_cast<int>(static_cast<float>(hSlidersTop) + 3.0f * hStep) + 2;
        g.setColour(juce::Colour(0xff9ca3af));
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText("QUICK VOICING", ix + 14, presetsLabelY, m.inspectorW - 28, 12, juce::Justification::left);

        // Always-visible Stereo Voicing legend card (+ compact amber banner if Chromatic)
        const int cardY = presetsLabelY + 38;
        const int cardH = footerY - cardY - 8;
        if (cardH >= 46) {
            const bool warnChr = (scaleMode == 0 && (harm.third || harm.fifth));
            const int drawH = std::min(cardH, warnChr ? 78 : 58);
            const juce::Rectangle<float> card(static_cast<float>(ix + 12), static_cast<float>(cardY),
                                              static_cast<float>(m.inspectorW - 24), static_cast<float>(drawH));
            g.setColour(juce::Colour(0xff232328));
            g.fillRoundedRectangle(card, 5.0f);
            g.setColour(warnChr ? juce::Colour(0x66f59e0b) : juce::Colour(0xff383842));
            g.drawRoundedRectangle(card, 5.0f, 1.0f);

            int legendTop = cardY + 6;
            if (warnChr && drawH >= 68) {
                g.setColour(juce::Colour(0x28f59e0b));
                g.fillRoundedRectangle(static_cast<float>(ix + 17), static_cast<float>(cardY + 5),
                                       static_cast<float>(m.inspectorW - 34), 16.0f, 3.0f);
                g.setColour(juce::Colour(0xfffbbf24));
                g.setFont(juce::FontOptions(8.6f, juce::Font::bold));
                g.drawText("Chromatic: click Detect for in-key harmony",
                           ix + 22, cardY + 5, m.inspectorW - 44, 16, juce::Justification::centredLeft);
                legendTop = cardY + 25;
            }
            g.setColour(juce::Colour(0xffa1a1aa));
            g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
            g.drawText("STEREO VOICING (" + keyRootName(keyRoot) + " " + scaleShortName(scaleMode) + ")",
                       ix + 20, legendTop, m.inspectorW - 40, 12, juce::Justification::left);
            const struct { bool on; juce::Colour col; const char* txt; } items[4] = {
                { harm.third,   juce::Colour(0xff38bdf8), "3rd L" },
                { harm.fifth,   juce::Colour(0xff34d399), "5th R" },
                { harm.octave,  juce::Colour(0xff818cf8), "Oct C" },
                { harm.doubler, juce::Colour(0xffc084fc), "Dbl L/R" }
            };
            const int ly = legendTop + 15;
            g.setFont(juce::FontOptions(8.9f, juce::Font::bold));
            for (int i = 0; i < 4; ++i) {
                const int colX = (i % 2 == 0) ? (ix + 20) : (ix + 20 + (m.inspectorW - 40) / 2);
                const int colY = ly + (i / 2) * 14;
                g.setColour(items[i].on ? items[i].col : juce::Colour(0xff4b4b55));
                g.fillEllipse(static_cast<float>(colX), static_cast<float>(colY + 3), 6.0f, 6.0f);
                g.setColour(items[i].on ? juce::Colour(0xfff4f4f5) : juce::Colour(0xff71717a));
                g.drawText(items[i].txt, colX + 10, colY, 64, 12, juce::Justification::left);
            }
        }
    } else {
        const bool hasSel = (selectedNoteId_ >= 0);
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawText(hasSel ? "SELECTED NOTE OVERRIDES" : "NO NOTE SELECTED",
                   ix + 14, rowsTop + 2, m.inspectorW - 28, 13, juce::Justification::left);

        static const char* kNoteLabels[4] = { "Local Drift", "Local Vibrato", "Local Formant", "Local Gain" };
        g.setColour(hasSel ? juce::Colour(0xffcbd5e1) : juce::Colour(0xff6b7280));
        g.setFont(juce::FontOptions(10.0f));
        const int noteStep = std::clamp((footerY - rowsTop - 62) / 4, 34, 42);
        for (int i = 0; i < 4; ++i) {
            const int ly = rowsTop + 22 + i * noteStep;
            g.drawText(kNoteLabels[i], ix + 14, ly, m.inspectorW - 28, 13, juce::Justification::left);
        }
        if (!hasSel) {
            const int tipY = rowsTop + 22 + 4 * noteStep + 34;
            if (footerY - tipY >= 20) {
                g.setColour(juce::Colour(0xff94a3b8));
                g.setFont(juce::FontOptions(9.0f));
                g.drawFittedText("Click any vocal note blob to adjust local Drift, Vibrato, Formant & Gain (saved in .cpr).",
                                 ix + 14, tipY, m.inspectorW - 28, footerY - tipY - 6,
                                 juce::Justification::topLeft, 3);
            }
        }
    }
}

void VoxeraAudioProcessorEditor::resized() {
    const auto m = computeMetrics();
    const int w = getWidth();
    const int h = getHeight();

    // Responsive single-row toolbar: hide rightmost extras cleanly if Cubase Lower Zone is extra narrow
    const int maxBarX = w - m.inspectorW - 6;
    const bool tight = (w - m.inspectorW < 760);
    int bx = tight ? 118 : 128;
    const int by = 7;
    const int bh = 24;
    const int gap = tight ? 2 : 3;

    const int keyW = tight ? 42 : 48;
    const int scaleW = tight ? 46 : 54;
    keyBox_.setBounds(bx, by, keyW, bh);      bx += keyW + gap;
    scaleBox_.setBounds(bx, by, scaleW, bh);  bx += scaleW + gap;

    const int btnW = tight ? 36 : 42;
    auto placeBtn = [&](juce::TextButton& b, int bw) {
        const bool fits = (bx + bw <= maxBarX);
        b.setVisible(fits);
        if (fits) {
            b.setBounds(bx, by, bw, bh);
            bx += bw + gap;
        }
    };
    placeBtn(detectKeyBtn_, tight ? 40 : 46);
    bx += (tight ? 4 : 8);
    placeBtn(autoBtn_,   btnW);
    placeBtn(resetBtn_,  btnW);
    placeBtn(undoBtn_,   btnW - 2);
    placeBtn(redoBtn_,   btnW - 2);
    placeBtn(splitBtn_,  btnW - 4);
    placeBtn(glueBtn_,   btnW - 4);
    bx += (tight ? 4 : 9);
    placeBtn(blobsBtn_,  btnW);
    placeBtn(curveBtn_,  btnW);
    placeBtn(labelsBtn_, btnW + 2);
    placeBtn(fitBtn_,    tight ? 28 : 34);

    // Match paint() inspector metrics identically
    const int compact = (h < 395) ? 1 : 0;
    const int headerY = m.topBarH + (compact ? 6 : 10);
    const int tabsY = headerY + (compact ? 17 : 21);
    const int rowsTop = tabsY + 28;
    const int footerH = 34;
    const int footerY = h - footerH;
    const int ix = w - m.inspectorW + 12;
    const int sw = m.inspectorW - 24;
    const int tabW = (sw - 6) / 3;
    tuneTabBtn_.setBounds(ix, tabsY, tabW, 20);
    harmonyTabBtn_.setBounds(ix + tabW + 3, tabsY, tabW + 2, 20);
    noteTabBtn_.setBounds(ix + tabW * 2 + 8, tabsY, tabW - 2, 20);

    // Always-visible footer bar: A / B snapshot compare + LIVE dot + Bypass (all 3 tabs)
    const int halfW = (sw - 4) / 2;
    abABtn_.setBounds(ix, footerY + 7, 28, 20);
    abBBtn_.setBounds(ix + 31, footerY + 7, 28, 20);
    bypassToggle_.setBounds(ix + sw - 86, footerY + 6, 86, 22);

    // Tune tab layout (Formant Lock sits cleanly inside Tune tab right above footer)
    const int tuneBodyH = std::max(180, footerY - rowsTop - 28);
    const float rowStep = std::clamp(static_cast<float>(tuneBodyH) / 6.0f, 27.0f, 38.0f);
    juce::Slider* sliders[6] = {
        &pitchShiftSlider_, &formantShiftSlider_, &correctionSlider_,
        &driftSmoothSlider_, &transitionMsSlider_, &vibratoKeepSlider_
    };
    for (int i = 0; i < 6; ++i) {
        const int sy = static_cast<int>(static_cast<float>(rowsTop) + static_cast<float>(i) * rowStep) + 12;
        sliders[i]->setBounds(ix, sy, sw, 18);
    }
    formantLockToggle_.setBounds(ix, footerY - 24, sw, 20);

    // Harmony tab layout + Quick Voicing presets
    hThirdToggle_.setBounds(ix, rowsTop + 2, halfW + 4, 22);
    hFifthToggle_.setBounds(ix + halfW + 6, rowsTop + 2, halfW - 2, 22);
    hOctaveToggle_.setBounds(ix, rowsTop + 27, halfW + 4, 22);
    doublerToggle_.setBounds(ix + halfW + 6, rowsTop + 27, halfW - 2, 22);

    const int hSlidersTop = rowsTop + 58;
    const float hStep = std::clamp(static_cast<float>(std::max(96, footerY - hSlidersTop - 108)) / 3.0f, 30.0f, 38.0f);
    juce::Slider* hSliders[3] = { &hMixSlider_, &hSpreadSlider_, &hFormantSlider_ };
    for (int i = 0; i < 3; ++i) {
        const int sy = static_cast<int>(static_cast<float>(hSlidersTop) + static_cast<float>(i) * hStep) + 13;
        hSliders[i]->setBounds(ix, sy, sw, 18);
    }

    const int presetsY = static_cast<int>(static_cast<float>(hSlidersTop) + 3.0f * hStep) + 16;
    const int pGap = 3;
    const int wOff   = 38;
    const int wDbl   = 62;
    const int wTriad = 60;
    const int wChoir = sw - (wOff + wDbl + wTriad + pGap * 3);
    int px = ix;
    hPresetOffBtn_.setBounds(px, presetsY, wOff, 20);     px += wOff + pGap;
    hPresetDblBtn_.setBounds(px, presetsY, wDbl, 20);     px += wDbl + pGap;
    hPresetTriadBtn_.setBounds(px, presetsY, wTriad, 20); px += wTriad + pGap;
    hPresetChoirBtn_.setBounds(px, presetsY, wChoir, 20);

    // Note override tab layout (4 sliders + Reset Note)
    const int noteStep = std::clamp((footerY - rowsTop - 62) / 4, 34, 42);
    noteDriftSlider_.setBounds(ix, rowsTop + 22 + 0 * noteStep + 13, sw, 18);
    noteVibSlider_.setBounds(ix,   rowsTop + 22 + 1 * noteStep + 13, sw, 18);
    noteFormantSlider_.setBounds(ix, rowsTop + 22 + 2 * noteStep + 13, sw, 18);
    noteGainSlider_.setBounds(ix,  rowsTop + 22 + 3 * noteStep + 13, sw, 18);
    resetNoteBtn_.setBounds(ix, rowsTop + 22 + 4 * noteStep + 2, sw, 24);
}
