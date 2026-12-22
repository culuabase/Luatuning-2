import JSZip from 'jszip';
import { NOTE_NAMES } from '../audio/musicTheory';
import { getAppVersion } from '../config/version';
import { MacroTuningParams, ScaleConfig } from '../types/vocal';

export interface VSTProjectFile {
  path: string;
  language: 'cmake' | 'cpp' | 'markdown' | 'yaml';
  summary: string;
  content: string;
}

export function generateCubaseVST3ProjectFiles(
  scale: ScaleConfig,
  macros: MacroTuningParams,
  bpm: number,
  buildTag?: string
): VSTProjectFile[] {
  const rootName = NOTE_NAMES[((scale.root % 12) + 12) % 12];
  const version = getAppVersion();
  const displayTag = buildTag || `v${version}`;

  const cmakeLists = `cmake_minimum_required(VERSION 3.22)
project(LuaTuning VERSION ${version} LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_subdirectory(JUCE)

if(DEFINED ENV{ARA_SDK_PATH})
    juce_set_ara_sdk_path("$ENV{ARA_SDK_PATH}")
else()
    juce_set_ara_sdk_path("\${CMAKE_CURRENT_SOURCE_DIR}/ARA_SDK")
endif()

juce_add_plugin(LuaTuning
    COMPANY_NAME "LuaTuning Audio"
    PLUGIN_MANUFACTURER_CODE LuaT
    PLUGIN_CODE LtA2
    BUNDLE_ID "com.luatuning.ara"
    FORMATS VST3 Standalone
    PRODUCT_NAME "LuaTuning"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    IS_ARA_EFFECT TRUE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    VST3_CATEGORIES "Fx" "Pitch Shift" "Vocal"
    ARA_ANALYSIS_TYPES kARAContentTypeNotes
)

target_sources(LuaTuning PRIVATE
    Source/PluginProcessor.cpp
    Source/PluginEditor.cpp
    Source/ARADocumentController.cpp
    Source/AudioEngine/PitchDetector.cpp
    Source/AudioEngine/PSOLAShifter.cpp
)

target_compile_definitions(LuaTuning PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
)

if(MSVC)
    target_compile_options(LuaTuning PRIVATE /utf-8)
endif()

target_link_libraries(LuaTuning PRIVATE
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags
)
`;

  const presetConfigH = `#pragma once
// Auto-exported from LửaTuning (${displayTag})
namespace luatuning::config {
    inline constexpr const char* kPluginVersion        = "${version}";
    inline constexpr const char* kExportBuildTag       = "${displayTag}";
    inline constexpr int         kDefaultKeyRoot       = ${scale.root};        // ${rootName}
    inline constexpr const char* kDefaultScaleName     = "${scale.type}";
    inline constexpr float       kSessionBpm           = ${bpm.toFixed(1)}f;
    inline constexpr float       kDefaultCorrectionAmt = ${(macros.correctionAmount / 100).toFixed(3)}f;
    inline constexpr float       kDefaultDriftSmooth   = ${(macros.driftSmooth / 100).toFixed(3)}f;
    inline constexpr float       kDefaultTransitionMs  = ${macros.transitionSpeedMs.toFixed(1)}f;
    inline constexpr float       kDefaultVibratoKeep   = ${(macros.vibratoKeep / 100).toFixed(3)}f;
    inline constexpr float       kDefaultHumanize      = ${(macros.humanize / 100).toFixed(3)}f;
    inline constexpr bool        kDefaultFormantLock   = ${macros.formantLock ? 'true' : 'false'};
}
`;

  const pluginProcessorH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <memory>
#include "AudioEngine/PSOLAShifter.h"
#include "AudioEngine/PitchDetector.h"

class LuaTuningAudioProcessor : public juce::AudioProcessor,
                                public juce::AudioProcessorARAExtension {
public:
    LuaTuningAudioProcessor();
    ~LuaTuningAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 0.0; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState& getAPVTS() noexcept { return apvts_; }
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();

private:
    juce::AudioProcessorValueTreeState apvts_;
    luatuning::dsp::PSOLAShifter shifter_;
    std::vector<luatuning::dsp::VocalNoteEvent> activeNotes_;
    juce::AudioBuffer<float> scratch_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(LuaTuningAudioProcessor)
};
`;

  const pluginProcessorCpp = `#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "AudioEngine/VocalPresetConfig.h"

LuaTuningAudioProcessor::LuaTuningAudioProcessor()
    : AudioProcessor(BusesProperties()
        .withInput("Input", juce::AudioChannelSet::stereo(), true)
        .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PARAMETERS", createParameterLayout()) {}

juce::AudioProcessorValueTreeState::ParameterLayout LuaTuningAudioProcessor::createParameterLayout() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "pitch_shift", 1 }, "Pitch Shift",
        juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), 0.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "formant_shift", 1 }, "Formant Shift",
        juce::NormalisableRange<float>(-12.0f, 12.0f, 0.1f), 0.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "correction", 1 }, "Correction",
        juce::NormalisableRange<float>(0.0f, 100.0f, 1.0f),
        luatuning::config::kDefaultCorrectionAmt * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "drift_smooth", 1 }, "Drift Smooth",
        juce::NormalisableRange<float>(0.0f, 100.0f, 1.0f),
        luatuning::config::kDefaultDriftSmooth * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "transition_ms", 1 }, "Transition Ms",
        juce::NormalisableRange<float>(0.0f, 200.0f, 1.0f),
        luatuning::config::kDefaultTransitionMs));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "vibrato_keep", 1 }, "Vibrato Keep",
        juce::NormalisableRange<float>(0.0f, 150.0f, 1.0f),
        luatuning::config::kDefaultVibratoKeep * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "formant_lock", 1 }, "Formant Lock",
        luatuning::config::kDefaultFormantLock));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "bypass", 1 }, "Bypass", false));
    return { params.begin(), params.end() };
}

void LuaTuningAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    shifter_.prepare(sampleRate, samplesPerBlock);
}

void LuaTuningAudioProcessor::releaseResources() {
    shifter_.reset();
}

void LuaTuningAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) {
    juce::ScopedNoDenormals noDenormals;

    if (isBoundToARA()) {
        return;
    }

    const int numSamples = buffer.getNumSamples();
    if (numSamples > 0 && buffer.getNumChannels() > 0) {
        const float pitchShiftSt = apvts_.getRawParameterValue("pitch_shift")->load();
        const float formantShiftSt = apvts_.getRawParameterValue("formant_shift")->load();
        const bool formantLock = apvts_.getRawParameterValue("formant_lock")->load() > 0.5f;
        const bool bypass = apvts_.getRawParameterValue("bypass")->load() > 0.5f;

        scratch_.setSize(1, numSamples, false, false, true);
        shifter_.renderRegion(buffer.getReadPointer(0),
                              scratch_.getWritePointer(0),
                              numSamples,
                              0.0,
                              activeNotes_,
                              formantLock,
                              bypass,
                              pitchShiftSt,
                              formantShiftSt);
        for (int ch = 0; ch < buffer.getNumChannels(); ++ch) {
            buffer.copyFrom(ch, 0, scratch_, 0, 0, numSamples);
        }
    }
}

juce::AudioProcessorEditor* LuaTuningAudioProcessor::createEditor() {
    return new LuaTuningAudioProcessorEditor(*this);
}

void LuaTuningAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts_.copyState();
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    if (xml != nullptr) copyXmlToBinary(*xml, destData);
}

void LuaTuningAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName(apvts_.state.getType())) {
        apvts_.replaceState(juce::ValueTree::fromXml(*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new LuaTuningAudioProcessor();
}
`;

  const pluginEditorH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <memory>
#include "ARADocumentController.h"
#include "PluginProcessor.h"

class LuaTuningAudioProcessorEditor : public juce::AudioProcessorEditor,
                                      public juce::AudioProcessorEditorARAExtension,
                                      private juce::Timer {
public:
    explicit LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p);
    ~LuaTuningAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;
    void mouseDoubleClick(const juce::MouseEvent& e) override;
    void mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) override;

private:
    void timerCallback() override;
    void styleSlider(juce::Slider& slider, const juce::String& suffix);
    void styleToolButton(juce::TextButton& btn, bool isToggle);
    void refreshFromARA();

    LuaTuningARADocumentController* getSpecialisedController() const noexcept;
    juce::ARAAudioSource* getActiveAudioSource() const noexcept;

    struct LayoutMetrics {
        int topBarH = 38;
        int rulerH = 22;
        int keyRailW = 48;
        int inspectorW = 248;
        int minimapH = 44;
        int gridX = 48;
        int gridY = 60;
        int gridW = 500;
        int gridH = 280;
        int minimapY = 340;
    };
    LayoutMetrics computeMetrics() const noexcept;
    int hitTestNoteId(juce::Point<int> pos) const noexcept;
    float midiToY(float midi, const LayoutMetrics& m) const noexcept;
    float yToMidi(float y, const LayoutMetrics& m) const noexcept;
    float timeToX(double t, const LayoutMetrics& m) const noexcept;
    double xToTime(float x, const LayoutMetrics& m) const noexcept;
    void fitMidiRangeToNotes();

    LuaTuningAudioProcessor& processor_;

    AnalyzedSourceData cachedData_;
    const juce::ARAAudioSource* activeSourcePtr_ = nullptr;
    bool araSampleAccessOk_ = false;

    bool showBlobs_ = true;
    bool showCurve_ = true;
    bool showLabels_ = true;
    double viewStartSec_ = 0.0;
    double viewSpanSec_ = 8.0;
    float minMidi_ = 48.0f;
    float maxMidi_ = 74.0f;

    int selectedNoteId_ = -1;
    int draggingNoteId_ = -1;
    float dragStartY_ = 0.0f;
    float dragStartTargetMidi_ = 60.0f;
    bool draggingMinimap_ = false;

    juce::TextButton autoBtn_   { "Auto" };
    juce::TextButton resetBtn_  { "Reset" };
    juce::TextButton blobsBtn_  { "Blobs" };
    juce::TextButton curveBtn_  { "Curve" };
    juce::TextButton labelsBtn_ { "Labels" };

    juce::Slider pitchShiftSlider_;
    juce::Slider formantShiftSlider_;
    juce::Slider correctionSlider_;
    juce::Slider driftSmoothSlider_;
    juce::Slider transitionMsSlider_;
    juce::Slider vibratoKeepSlider_;
    juce::ToggleButton formantLockToggle_ { "Formant Lock" };
    juce::ToggleButton bypassToggle_ { "Bypass" };

    using SliderAttachment = juce::AudioProcessorValueTreeState::SliderAttachment;
    using ButtonAttachment = juce::AudioProcessorValueTreeState::ButtonAttachment;

    std::unique_ptr<SliderAttachment> pitchShiftAttach_;
    std::unique_ptr<SliderAttachment> formantShiftAttach_;
    std::unique_ptr<SliderAttachment> correctionAttach_;
    std::unique_ptr<SliderAttachment> driftSmoothAttach_;
    std::unique_ptr<SliderAttachment> transitionMsAttach_;
    std::unique_ptr<SliderAttachment> vibratoKeepAttach_;
    std::unique_ptr<ButtonAttachment> formantLockAttach_;
    std::unique_ptr<ButtonAttachment> bypassAttach_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(LuaTuningAudioProcessorEditor)
};
`;

  const pluginEditorCpp = `#include "PluginEditor.h"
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
        { 0.00f,  62.0f, 0.0f, 255.0f },
        { 0.32f,  92.0f, 0.0f, 240.0f },
        { 0.58f, 146.0f, 0.0f, 198.0f },
        { 0.80f, 206.0f, 0.0f, 134.0f },
        { 1.00f, 242.0f, 0.0f,  66.0f },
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

LuaTuningAudioProcessorEditor::LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p)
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

LuaTuningAudioProcessorEditor::~LuaTuningAudioProcessorEditor() {
    stopTimer();
}

void LuaTuningAudioProcessorEditor::styleToolButton(juce::TextButton& btn, bool isToggle) {
    btn.setClickingTogglesState(isToggle);
    btn.setColour(juce::TextButton::buttonColourId, juce::Colour(0xff252529));
    btn.setColour(juce::TextButton::buttonOnColourId, juce::Colour(0xff6d28d9));
    btn.setColour(juce::TextButton::textColourOffId, juce::Colour(0xffd4d4d8));
    btn.setColour(juce::TextButton::textColourOnId, juce::Colour(0xffffffff));
    addAndMakeVisible(btn);
}

void LuaTuningAudioProcessorEditor::styleSlider(juce::Slider& slider, const juce::String& suffix) {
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

LuaTuningARADocumentController* LuaTuningAudioProcessorEditor::getSpecialisedController() const noexcept {
    if (!isARAEditorView()) return nullptr;
    auto* ev = getARAEditorView();
    if (ev == nullptr) return nullptr;
    return juce::ARADocumentControllerSpecialisation::getSpecialisedDocumentController<LuaTuningARADocumentController>(
        ev->getDocumentController());
}

juce::ARAAudioSource* LuaTuningAudioProcessorEditor::getActiveAudioSource() const noexcept {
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

void LuaTuningAudioProcessorEditor::fitMidiRangeToNotes() {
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

void LuaTuningAudioProcessorEditor::refreshFromARA() {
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

void LuaTuningAudioProcessorEditor::timerCallback() {
    if (draggingNoteId_ < 0 && !draggingMinimap_) {
        refreshFromARA();
    }
}

LuaTuningAudioProcessorEditor::LayoutMetrics LuaTuningAudioProcessorEditor::computeMetrics() const noexcept {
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

float LuaTuningAudioProcessorEditor::midiToY(float midi, const LayoutMetrics& m) const noexcept {
    const float span = std::max(1.0f, maxMidi_ - minMidi_);
    const float norm = (maxMidi_ - midi) / span;
    return static_cast<float>(m.gridY) + norm * static_cast<float>(m.gridH);
}

float LuaTuningAudioProcessorEditor::yToMidi(float y, const LayoutMetrics& m) const noexcept {
    const float span = std::max(1.0f, maxMidi_ - minMidi_);
    const float norm = (y - static_cast<float>(m.gridY)) / std::max(1.0f, static_cast<float>(m.gridH));
    return maxMidi_ - norm * span;
}

float LuaTuningAudioProcessorEditor::timeToX(double t, const LayoutMetrics& m) const noexcept {
    const double span = std::max(0.5, viewSpanSec_);
    return static_cast<float>(m.gridX) + static_cast<float>((t - viewStartSec_) / span) * static_cast<float>(m.gridW);
}

double LuaTuningAudioProcessorEditor::xToTime(float x, const LayoutMetrics& m) const noexcept {
    const double span = std::max(0.5, viewSpanSec_);
    return viewStartSec_ + (static_cast<double>(x - static_cast<float>(m.gridX)) / std::max(1.0f, static_cast<float>(m.gridW))) * span;
}

int LuaTuningAudioProcessorEditor::hitTestNoteId(juce::Point<int> pos) const noexcept {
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

void LuaTuningAudioProcessorEditor::mouseDown(const juce::MouseEvent& e) {
    const auto m = computeMetrics();
    const auto pos = e.getPosition();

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

void LuaTuningAudioProcessorEditor::mouseDrag(const juce::MouseEvent& e) {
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

void LuaTuningAudioProcessorEditor::mouseUp(const juce::MouseEvent&) {
    draggingNoteId_ = -1;
    draggingMinimap_ = false;
}

void LuaTuningAudioProcessorEditor::mouseDoubleClick(const juce::MouseEvent& e) {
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

void LuaTuningAudioProcessorEditor::mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) {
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

void LuaTuningAudioProcessorEditor::paint(juce::Graphics& g) {
    const int w = getWidth();
    const int h = getHeight();
    const auto m = computeMetrics();

    g.fillAll(juce::Colour(0xff28282b));

    g.setColour(juce::Colour(0xff343437));
    g.fillRect(0, 0, w, m.topBarH);
    g.setColour(juce::Colour(0xff141416));
    g.fillRect(0, m.topBarH - 1, w, 1);

    g.setColour(juce::Colour(0xfff4f4f5));
    g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
    g.drawText(juce::String(juce::CharPointer_UTF8("L\\xE1\\xBB\\xAD" "aTuning v")) + luatuning::config::kPluginVersion,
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

    g.saveState();
    g.reduceClipRegion(m.gridX, m.gridY, m.gridW, m.gridH);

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
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(13.0f, juce::Font::bold));
        g.drawText(araBound
                       ? "Chon Audio Event vocal trong Cubase de tu dong phan tich YIN..."
                       : "Che do VST3 Insert (dung Audio -> Extensions -> LuaTuning cho ARA 2)",
                   m.gridX + 20, m.gridY + m.gridH / 2 - 18, m.gridW - 40, 36,
                   juce::Justification::centred);
    }

    g.restoreState();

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

void LuaTuningAudioProcessorEditor::resized() {
    const auto m = computeMetrics();
    const int w = getWidth();
    const int h = getHeight();

    int bx = 136;
    const int by = 7;
    const int bh = 24;
    const int bw = 46;
    const int gap = 4;
    for (auto* b : { &autoBtn_, &resetBtn_, &blobsBtn_, &curveBtn_, &labelsBtn_ }) {
        b->setBounds(bx, by, bw, bh);
        bx += bw + gap;
    }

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
`;

  const araControllerH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <mutex>
#include <unordered_map>
#include <vector>
#include "AudioEngine/PitchDetector.h"

struct AnalyzedSourceData {
    std::vector<luatuning::dsp::VocalNoteEvent> notes;
    std::vector<float> waveformPeaks;
    double durationSec = 0.0;
    double sampleRate = 44100.0;
};

class LuaTuningARADocumentController : public juce::ARADocumentControllerSpecialisation {
public:
    using juce::ARADocumentControllerSpecialisation::ARADocumentControllerSpecialisation;

    bool doRestoreObjectsFromStream(juce::ARAInputStream& input,
                                    const juce::ARARestoreObjectsFilter* filter) noexcept override;
    bool doStoreObjectsToStream(juce::ARAOutputStream& output,
                                const juce::ARAStoreObjectsFilter* filter) noexcept override;

    void analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource);
    const std::vector<luatuning::dsp::VocalNoteEvent>* getNotesForSource(const juce::ARAAudioSource* src) const;
    AnalyzedSourceData copyAnalyzedSource(const juce::ARAAudioSource* src) const;

    void setNoteTargetMidi(const juce::ARAAudioSource* src, int noteId, float targetMidi);
    void applyAutoCorrection(const juce::ARAAudioSource* src, float correctionAmount01);
    void resetNotes(const juce::ARAAudioSource* src);

protected:
    juce::ARAPlaybackRenderer* doCreatePlaybackRenderer() noexcept override;

private:
    std::unordered_map<const juce::ARAAudioSource*, AnalyzedSourceData> analysisCache_;
    mutable std::mutex cacheMutex_;
};
`;

  const araControllerCpp = `#include "ARADocumentController.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <cmath>

void LuaTuningARADocumentController::analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource) {
    if (audioSource == nullptr) return;
    if (!audioSource->isSampleAccessEnabled()) return;
    {
        std::scoped_lock lock(cacheMutex_);
        if (analysisCache_.find(audioSource) != analysisCache_.end()) return;
    }

    const double sr = audioSource->getSampleRate();
    const juce::int64 totalSamples = static_cast<juce::int64>(audioSource->getSampleCount());
    if (sr <= 0.0 || totalSamples <= 2048) return;

    const juce::int64 maxSamples = static_cast<juce::int64>(sr * 45.0);
    const int numSamples = static_cast<int>(std::min(totalSamples, maxSamples));

    juce::ARAAudioSourceReader reader(audioSource);
    if (!reader.isValid()) return;

    juce::AudioBuffer<float> mono(1, numSamples);
    mono.clear();
    if (!reader.read(&mono, 0, numSamples, 0, true, false)) return;

    const float* data = mono.getReadPointer(0);

    constexpr int kNumPeaks = 600;
    std::vector<float> peaks(kNumPeaks, 0.0f);
    const int bucketSize = std::max(1, numSamples / kNumPeaks);
    float globalMax = 0.001f;
    for (int b = 0; b < kNumPeaks; ++b) {
        const int s = b * bucketSize;
        const int e = std::min(numSamples, s + bucketSize);
        float p = 0.0f;
        for (int i = s; i < e; ++i) {
            const float a = std::abs(data[i]);
            if (a > p) p = a;
        }
        peaks[static_cast<size_t>(b)] = p;
        if (p > globalMax) globalMax = p;
    }
    for (float& p : peaks) p /= globalMax;

    luatuning::dsp::PitchDetector detector(sr, 1536, 256);
    auto notes = detector.segmentBuffer({ data, static_cast<size_t>(numSamples) });

    AnalyzedSourceData out;
    out.notes = std::move(notes);
    out.waveformPeaks = std::move(peaks);
    out.durationSec = static_cast<double>(numSamples) / sr;
    out.sampleRate = sr;

    std::scoped_lock lock(cacheMutex_);
    analysisCache_[audioSource] = std::move(out);
}

const std::vector<luatuning::dsp::VocalNoteEvent>*
LuaTuningARADocumentController::getNotesForSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    return (it != analysisCache_.end()) ? &it->second.notes : nullptr;
}

AnalyzedSourceData LuaTuningARADocumentController::copyAnalyzedSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return {};
    return it->second;
}

void LuaTuningARADocumentController::setNoteTargetMidi(const juce::ARAAudioSource* src, int noteId, float targetMidi) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.notes) {
        if (n.id == noteId) {
            n.targetMidi = std::clamp(targetMidi, 36.0f, 88.0f);
            break;
        }
    }
}

void LuaTuningARADocumentController::applyAutoCorrection(const juce::ARAAudioSource* src, float correctionAmount01) {
    const float amt = std::clamp(correctionAmount01, 0.0f, 1.0f);
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.notes) {
        if (n.isUnvoiced) continue;
        const float snapped = std::round(n.originalMidi);
        n.targetMidi = n.originalMidi + (snapped - n.originalMidi) * amt;
    }
}

void LuaTuningARADocumentController::resetNotes(const juce::ARAAudioSource* src) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.notes) {
        n.targetMidi = n.originalMidi;
    }
}

bool LuaTuningARADocumentController::doRestoreObjectsFromStream(juce::ARAInputStream&,
                                                                const juce::ARARestoreObjectsFilter*) noexcept {
    return true;
}

bool LuaTuningARADocumentController::doStoreObjectsToStream(juce::ARAOutputStream&,
                                                            const juce::ARAStoreObjectsFilter*) noexcept {
    return true;
}

juce::ARAPlaybackRenderer* LuaTuningARADocumentController::doCreatePlaybackRenderer() noexcept {
    return new juce::ARAPlaybackRenderer(getDocumentController());
}

const ARA::ARAFactory* JUCE_CALLTYPE createARAFactory() {
    return juce::ARADocumentControllerSpecialisation::createARAFactory<LuaTuningARADocumentController>();
}
`;

  const pitchDetectorH = `#pragma once
#include <span>
#include <vector>

namespace luatuning::dsp {

struct PitchFrame {
    double timeSec = 0.0;
    float midiPitch = 0.0f;
    float rms = 0.0f;
    float confidence = 0.0f;
    bool voiced = false;
};

struct VocalNoteEvent {
    int id = 0;
    double startSec = 0.0;
    double endSec = 0.0;
    float originalMidi = 60.0f;
    float targetMidi = 60.0f;
    float vibratoScale = 1.0f;
    float driftFlatten = 0.0f;
    float formantShiftSt = 0.0f;
    float gainDb = 0.0f;
    bool isUnvoiced = false;
    std::vector<PitchFrame> contour;
};

class PitchDetector {
public:
    explicit PitchDetector(double sampleRate, int frameSize = 2048, int hopSize = 512);
    void prepare(double newSampleRate);
    PitchFrame analyzeFrame(std::span<const float> monoFrame, double timeSec) const;
    std::vector<VocalNoteEvent> segmentBuffer(std::span<const float> monoSamples) const;

private:
    double sampleRate_ = 44100.0;
    int frameSize_ = 2048;
    int hopSize_ = 512;
    float yinThreshold_ = 0.16f;
    float minFreqHz_ = 75.0f;
    float maxFreqHz_ = 950.0f;
};

} // namespace luatuning::dsp
`;

  const pitchDetectorCpp = `#include "PitchDetector.h"
#include <algorithm>
#include <cmath>

namespace luatuning::dsp {

PitchDetector::PitchDetector(double sampleRate, int frameSize, int hopSize)
    : sampleRate_(sampleRate), frameSize_(frameSize), hopSize_(hopSize) {}

void PitchDetector::prepare(double newSampleRate) { sampleRate_ = newSampleRate; }

PitchFrame PitchDetector::analyzeFrame(std::span<const float> monoFrame, double timeSec) const {
    PitchFrame out;
    out.timeSec = timeSec;
    if (monoFrame.size() < static_cast<size_t>(frameSize_)) return out;

    double energy = 0.0;
    int zeroCrossings = 0;
    for (int i = 0; i < frameSize_; ++i) {
        const float s = monoFrame[static_cast<size_t>(i)];
        energy += static_cast<double>(s) * s;
        if (i > 0 && ((s >= 0.0f) != (monoFrame[static_cast<size_t>(i - 1)] >= 0.0f)))
            ++zeroCrossings;
    }

    out.rms = std::sqrt(static_cast<float>(energy / frameSize_));
    if (out.rms < 0.014f || static_cast<float>(zeroCrossings) / static_cast<float>(frameSize_) > 0.19f) {
        out.voiced = false;
        return out;
    }

    const int half = frameSize_ / 2;
    const int minTau = std::max(2, static_cast<int>(sampleRate_ / maxFreqHz_));
    const int maxTau = std::min(half - 2, static_cast<int>(sampleRate_ / minFreqHz_));
    if (maxTau <= minTau) return out;

    std::vector<float> cmnd(static_cast<size_t>(maxTau + 1), 1.0f);
    float runningSum = 0.0f;
    for (int tau = 1; tau <= maxTau; ++tau) {
        float diff = 0.0f;
        for (int i = 0; i < half; ++i) {
            const float d = monoFrame[static_cast<size_t>(i)] - monoFrame[static_cast<size_t>(i + tau)];
            diff += d * d;
        }
        runningSum += diff;
        cmnd[static_cast<size_t>(tau)] = (runningSum > 1e-9f) ? (diff * static_cast<float>(tau) / runningSum) : 1.0f;
    }

    int tauEst = -1;
    for (int tau = minTau; tau < maxTau; ++tau) {
        if (cmnd[static_cast<size_t>(tau)] < yinThreshold_) {
            while (tau + 1 < maxTau && cmnd[static_cast<size_t>(tau + 1)] < cmnd[static_cast<size_t>(tau)]) ++tau;
            tauEst = tau;
            break;
        }
    }
    if (tauEst < 0) return out;

    float betterTau = static_cast<float>(tauEst);
    if (tauEst > minTau && tauEst < maxTau) {
        const float s0 = cmnd[static_cast<size_t>(tauEst - 1)];
        const float s1 = cmnd[static_cast<size_t>(tauEst)];
        const float s2 = cmnd[static_cast<size_t>(tauEst + 1)];
        const float denom = 2.0f * (s0 - 2.0f * s1 + s2);
        if (std::abs(denom) > 1e-6f) betterTau += (s0 - s2) / denom;
    }

    const float freqHz = static_cast<float>(sampleRate_) / betterTau;
    out.midiPitch = 69.0f + 12.0f * std::log2(freqHz / 440.0f);
    out.confidence = std::clamp(1.0f - cmnd[static_cast<size_t>(tauEst)], 0.0f, 1.0f);
    out.voiced = out.confidence > 0.56f;
    return out;
}

std::vector<VocalNoteEvent> PitchDetector::segmentBuffer(std::span<const float> monoSamples) const {
    std::vector<VocalNoteEvent> notes;
    if (monoSamples.size() < static_cast<size_t>(frameSize_)) return notes;
    const int numFrames = static_cast<int>((monoSamples.size() - static_cast<size_t>(frameSize_)) / static_cast<size_t>(hopSize_));
    int nextId = 1;
    std::vector<PitchFrame> active;
    auto flush = [&]() {
        if (active.size() >= 4) {
            VocalNoteEvent ev;
            ev.id = nextId++;
            ev.startSec = active.front().timeSec;
            ev.endSec = active.back().timeSec;
            std::vector<float> pitches;
            for (const auto& f : active) if (f.voiced) pitches.push_back(f.midiPitch);
            if (!pitches.empty()) {
                const auto mid = pitches.begin() + static_cast<std::ptrdiff_t>(pitches.size() / 2);
                std::nth_element(pitches.begin(), mid, pitches.end());
                ev.originalMidi = *mid;
                ev.targetMidi = ev.originalMidi;
                ev.contour = active;
                notes.push_back(std::move(ev));
            }
        }
        active.clear();
    };
    for (int f = 0; f < numFrames; ++f) {
        const auto off = static_cast<size_t>(f * hopSize_);
        const auto frame = analyzeFrame(monoSamples.subspan(off, static_cast<size_t>(frameSize_)), static_cast<double>(off) / sampleRate_);
        if (!frame.voiced) { flush(); continue; }
        if (!active.empty() && std::abs(frame.midiPitch - active.back().midiPitch) > 0.92f) flush();
        active.push_back(frame);
    }
    flush();
    return notes;
}

} // namespace luatuning::dsp
`;

  const psolaH = `#pragma once
#include "PitchDetector.h"
#include <vector>

namespace luatuning::dsp {

class PSOLAShifter {
public:
    void prepare(double sampleRate, int maxBlockSize);
    void reset();

    void renderRegion(const float* src,
                      float* dst,
                      int numSamples,
                      double regionStartSec,
                      const std::vector<VocalNoteEvent>& notes,
                      bool formantLock,
                      bool bypass,
                      float globalPitchShiftSt = 0.0f,
                      float globalFormantShiftSt = 0.0f) const;

private:
    double sampleRate_ = 44100.0;
    int grainSamples_ = 1920;
};

} // namespace luatuning::dsp
`;

  const psolaCpp = `#include "PSOLAShifter.h"
#include <algorithm>
#include <cmath>
#include <cstring>

namespace luatuning::dsp {

void PSOLAShifter::prepare(double sampleRate, int /*maxBlockSize*/) {
    sampleRate_ = sampleRate;
    grainSamples_ = std::max(512, static_cast<int>(sampleRate * 0.044));
}

void PSOLAShifter::reset() {}

static inline float readLinear(const float* data, int len, double pos) {
    if (pos < 0.0 || pos >= static_cast<double>(len - 1)) return 0.0f;
    const int i = static_cast<int>(pos);
    const float frac = static_cast<float>(pos - static_cast<double>(i));
    return data[i] + (data[i + 1] - data[i]) * frac;
}

void PSOLAShifter::renderRegion(const float* src,
                                float* dst,
                                int numSamples,
                                double regionStartSec,
                                const std::vector<VocalNoteEvent>& notes,
                                bool formantLock,
                                bool bypass,
                                float globalPitchShiftSt,
                                float globalFormantShiftSt) const {
    std::memcpy(dst, src, static_cast<size_t>(numSamples) * sizeof(float));
    if (bypass) return;
    constexpr double kTwoPi = 6.28318530717958647692;
    if (notes.empty()) {
        if (std::abs(globalPitchShiftSt) < 0.02f && std::abs(globalFormantShiftSt) < 0.05f) return;
        const double ratio = std::pow(2.0, static_cast<double>(globalPitchShiftSt) / 12.0);
        const double rateDiff = std::abs(ratio - 1.0);
        const float sign = (ratio >= 1.0) ? 1.0f : -1.0f;
        const float tilt = std::clamp(
            (formantLock ? (-globalPitchShiftSt * 0.015f) : 0.0f) + globalFormantShiftSt * 0.032f,
            -0.48f, 0.48f);
        double phase = 0.0;
        float lp = 0.0f;
        for (int i = 0; i < numSamples; ++i) {
            phase = std::fmod(phase + rateDiff, static_cast<double>(grainSamples_));
            const double p1 = phase / static_cast<double>(grainSamples_);
            const double p2 = std::fmod(p1 + 0.5, 1.0);
            const float w1 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p1));
            const float w2 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p2));
            const float v1 = readLinear(src, numSamples, static_cast<double>(i) + (p1 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            const float v2 = readLinear(src, numSamples, static_cast<double>(i) + (p2 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            float shifted = (rateDiff < 0.002) ? src[i] : (v1 * w1 + v2 * w2);
            const float hp = shifted - lp;
            lp = shifted * 0.7f + lp * 0.3f;
            dst[i] = shifted + hp * tilt;
        }
        return;
    }
    for (const auto& n : notes) {
        const int sIdx = std::max(0, static_cast<int>((n.startSec - regionStartSec) * sampleRate_));
        const int eIdx = std::min(numSamples, static_cast<int>((n.endSec - regionStartSec) * sampleRate_));
        if (eIdx <= sIdx + 16) continue;
        if (n.isUnvoiced) {
            const float g = std::pow(10.0f, n.gainDb / 20.0f);
            for (int i = sIdx; i < eIdx; ++i) dst[i] = src[i] * g;
            continue;
        }
        const float shiftSt = std::clamp(n.targetMidi - n.originalMidi + globalPitchShiftSt, -18.0f, 18.0f);
        const float totalFormant = n.formantShiftSt + globalFormantShiftSt;
        if (std::abs(shiftSt) < 0.02f && std::abs(totalFormant) < 0.05f && std::abs(n.gainDb) < 0.1f) continue;
        const double ratio = std::pow(2.0, static_cast<double>(shiftSt) / 12.0);
        const double rateDiff = std::abs(ratio - 1.0);
        const float sign = (ratio >= 1.0) ? 1.0f : -1.0f;
        const float gain = std::pow(10.0f, n.gainDb / 20.0f);
        const float tilt = std::clamp(
            (formantLock ? (-shiftSt * 0.015f) : 0.0f) + totalFormant * 0.032f,
            -0.48f, 0.48f);
        double phase = 0.0;
        float lp = 0.0f;
        const int fade = std::min((eIdx - sIdx) / 4, static_cast<int>(sampleRate_ * 0.010));
        for (int i = sIdx; i < eIdx; ++i) {
            phase = std::fmod(phase + rateDiff, static_cast<double>(grainSamples_));
            const double p1 = phase / static_cast<double>(grainSamples_);
            const double p2 = std::fmod(p1 + 0.5, 1.0);
            const float w1 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p1));
            const float w2 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p2));
            const float v1 = readLinear(src, numSamples, static_cast<double>(i) + (p1 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            const float v2 = readLinear(src, numSamples, static_cast<double>(i) + (p2 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            float shifted = (rateDiff < 0.002) ? src[i] : (v1 * w1 + v2 * w2);
            const float hp = shifted - lp;
            lp = shifted * 0.7f + lp * 0.3f;
            shifted = (shifted + hp * tilt) * gain;
            float mix = 1.0f;
            if (i - sIdx < fade) mix = static_cast<float>(i - sIdx) / static_cast<float>(std::max(1, fade));
            else if (eIdx - i < fade) mix = static_cast<float>(eIdx - i) / static_cast<float>(std::max(1, fade));
            dst[i] = src[i] * (1.0f - mix) + shifted * mix;
        }
    }
}

} // namespace luatuning::dsp
`;

  const workflowYaml = `name: Build LửaTuning VST3 (ARA 2)

on:
  push:
    branches: [main, master]
  workflow_dispatch:

jobs:
  build-vst3:
    runs-on: \${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        include:
          - os: windows-2022
            artifact_name: LuaTuning-VST3-ARA2-${displayTag}-Windows
            cmake_args: '-G "Visual Studio 17 2022" -A x64'
    steps:
      - uses: actions/checkout@v6
      - name: Clone JUCE 8.0.4
        run: git clone --depth 1 --branch 8.0.4 https://github.com/juce-framework/JUCE.git JUCE
      - name: Clone Celemony ARA 2 SDK (2.2.0 for JUCE 8.0.4)
        run: git clone --recursive --depth 1 --branch releases/2.2.0 https://github.com/Celemony/ARA_SDK.git ARA_SDK
      - name: Configure CMake
        run: cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \${{ matrix.cmake_args }}
      - name: Build VST3 Release
        run: cmake --build build --config Release --target LuaTuning_VST3 -j 4
      - name: List built artifacts
        shell: bash
        run: find build/LuaTuning_artefacts -maxdepth 4 -print || true
      - uses: actions/upload-artifact@v7
        with:
          name: \${{ matrix.artifact_name }}
          path: build/LuaTuning_artefacts/**/VST3/LuaTuning.vst3
          if-no-files-found: error
`;

  const readme = `# LửaTuning ${displayTag} — VST3 + ARA 2 cho Cubase

Gói mã nguồn đầy đủ (14 files) được xuất tự động từ **LửaTuning** với cấu hình tông **${rootName} (${scale.type})**, BPM **${bpm}**.

## Build tự động trên GitHub (không cần cài Visual Studio / Xcode)
1. Push thư mục này lên repository GitHub.
2. Vào tab **Actions**, GitHub sẽ tự biên dịch \`LuaTuning.vst3\` với **JUCE 8.0.4 + ARA SDK 2.2.0** cho **Windows (x64)**, tên gói \`LuaTuning-VST3-ARA2-${displayTag}-Windows\`.
3. Chép file \`.vst3\` vào \`C:\\Program Files\\Common Files\\VST3\\\`, mở Cubase → **Audio → Extensions → LửaTuning**.
`;

  return [
    { path: 'CMakeLists.txt', language: 'cmake', summary: `Cấu hình JUCE 8.0.4 + ARA SDK 2.2.0 (${version})`, content: cmakeLists },
    { path: 'Source/PluginProcessor.h', language: 'cpp', summary: 'Header JUCE AudioProcessor + ARA Extension', content: pluginProcessorH },
    { path: 'Source/PluginProcessor.cpp', language: 'cpp', summary: 'Xử lý audio & createPluginFilter()', content: pluginProcessorCpp },
    { path: 'Source/PluginEditor.h', language: 'cpp', summary: 'Header giao diện plugin VST3/ARA 2', content: pluginEditorH },
    { path: 'Source/PluginEditor.cpp', language: 'cpp', summary: 'Giao diện plugin hỗ trợ UTF-8 MSVC', content: pluginEditorCpp },
    { path: 'Source/ARADocumentController.h', language: 'cpp', summary: 'Header ARA 2 DocumentController & cache', content: araControllerH },
    { path: 'Source/ARADocumentController.cpp', language: 'cpp', summary: 'Zero-copy ARAAudioSourceReader & createARAFactory()', content: araControllerCpp },
    { path: 'Source/AudioEngine/VocalPresetConfig.h', language: 'cpp', summary: `Thông số phiên mix & build tag ${displayTag}`, content: presetConfigH },
    { path: 'Source/AudioEngine/PitchDetector.h', language: 'cpp', summary: 'Header bộ phân tích YIN & tách âm gió', content: pitchDetectorH },
    { path: 'Source/AudioEngine/PitchDetector.cpp', language: 'cpp', summary: 'Thuật toán YIN nội suy parabol C++20', content: pitchDetectorCpp },
    { path: 'Source/AudioEngine/PSOLAShifter.h', language: 'cpp', summary: 'Header Dual-Path TD-PSOLA shifter', content: psolaH },
    { path: 'Source/AudioEngine/PSOLAShifter.cpp', language: 'cpp', summary: 'Dual-Path TD-PSOLA + Formant Tilt shifter', content: psolaCpp },
    { path: '.github/workflows/build-vst3.yml', language: 'yaml', summary: `GitHub Actions build Windows x64 (${displayTag})`, content: workflowYaml },
    { path: 'README_CUBASE_ARA.md', language: 'markdown', summary: 'Hướng dẫn build & kích hoạt trong Cubase', content: readme },
  ];
}

export async function downloadCubaseVST3Zip(
  scale: ScaleConfig,
  macros: MacroTuningParams,
  bpm: number,
  buildTag?: string
): Promise<void> {
  const tag = buildTag || `v${getAppVersion()}`;
  const zip = new JSZip();
  const folderName = `LuaTuning-VST3-ARA2-${tag}`;
  const root = zip.folder(folderName);
  const files = generateCubaseVST3ProjectFiles(scale, macros, bpm, tag);
  for (const f of files) {
    root?.file(f.path, f.content);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${folderName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
