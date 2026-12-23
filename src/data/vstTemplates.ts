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
#include "ARADocumentController.h"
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
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { "key_root", 1 }, "Key Root",
        juce::StringArray { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" },
        luatuning::config::kDefaultKeyRoot));
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { "scale_mode", 1 }, "Scale Mode",
        juce::StringArray { "Chromatic", "Major", "Minor" },
        0));

    // Harmony & Stereo Doubler layer
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "harmony_third", 1 }, "Harmony 3rd", false));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "harmony_fifth", 1 }, "Harmony 5th", false));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "harmony_octave", 1 }, "Harmony Octave", false));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "doubler_on", 1 }, "Stereo Doubler", false));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "harmony_mix", 1 }, "Harmony Mix",
        juce::NormalisableRange<float>(0.0f, 100.0f, 1.0f), 35.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "harmony_spread", 1 }, "Stereo Spread",
        juce::NormalisableRange<float>(0.0f, 100.0f, 1.0f), 65.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "harmony_formant", 1 }, "Harmony Formant",
        juce::NormalisableRange<float>(-6.0f, 6.0f, 0.1f), 0.0f));

    return { params.begin(), params.end() };
}

void LuaTuningAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    shifter_.prepare(sampleRate, samplesPerBlock);
    if (isBoundToARA()) {
        prepareToPlayForARA(sampleRate, samplesPerBlock, getMainBusNumOutputChannels(), getProcessingPrecision());
    }
}

void LuaTuningAudioProcessor::releaseResources() {
    shifter_.reset();
    if (isBoundToARA()) {
        releaseResourcesForARA();
    }
}

void LuaTuningAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) {
    juce::ScopedNoDenormals noDenormals;

    if (isBoundToARA()) {
        const bool bypass = apvts_.getRawParameterValue("bypass")->load() > 0.5f;
        if (auto* renderer = getPlaybackRenderer<LuaTuningARAPlaybackRenderer>()) {
            renderer->setBypass(bypass);
        }
        if (processBlockForARA(buffer, isNonRealtime() ? Realtime::no : Realtime::yes, getPlayHead())) {
            return;
        }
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
    if (xml != nullptr) {
        copyXmlToBinary(*xml, destData);
    }
}

void LuaTuningAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName(apvts_.state.getType())) {
        apvts_.replaceState(juce::ValueTree::fromXml(*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new LuaTuningAudioProcessor();
}`;

  const pluginEditorH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <deque>
#include <memory>
#include <vector>
#include "ARADocumentController.h"
#include "PluginProcessor.h"

class VoviousLookAndFeel : public juce::LookAndFeel_V4 {
public:
    VoviousLookAndFeel();

    void drawLinearSlider(juce::Graphics& g, int x, int y, int width, int height,
                          float sliderPos, float minSliderPos, float maxSliderPos,
                          juce::Slider::SliderStyle style, juce::Slider& slider) override;

    void drawButtonBackground(juce::Graphics& g, juce::Button& button,
                              const juce::Colour& backgroundColour,
                              bool shouldDrawButtonAsHighlighted,
                              bool shouldDrawButtonAsDown) override;

    void drawToggleButton(juce::Graphics& g, juce::ToggleButton& button,
                          bool shouldDrawButtonAsHighlighted,
                          bool shouldDrawButtonAsDown) override;

    void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                      int buttonX, int buttonY, int buttonW, int buttonH,
                      juce::ComboBox& box) override;

    void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;
    void drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                           bool isSeparator, bool isActive, bool isHighlighted,
                           bool isTicked, bool hasSubMenu,
                           const juce::String& text, const juce::String& shortcutKeyText,
                           const juce::Drawable* icon, const juce::Colour* textColour) override;

    juce::Font getTextButtonFont(juce::TextButton&, int buttonHeight) override;
    juce::Font getComboBoxFont(juce::ComboBox&) override;
    juce::Label* createSliderTextBox(juce::Slider& slider) override;
};

class LuaTuningAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   public juce::AudioProcessorEditorARAExtension,
                                   private juce::Timer {
public:
    explicit LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p);
    ~LuaTuningAudioProcessorEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void mouseMove(const juce::MouseEvent& e) override;
    void mouseExit(const juce::MouseEvent& e) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;
    void mouseDoubleClick(const juce::MouseEvent& e) override;
    void mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) override;
    bool keyPressed(const juce::KeyPress& key) override;

private:
    void timerCallback() override;
    void styleSlider(juce::Slider& slider, const juce::String& suffix);
    void styleToolButton(juce::TextButton& btn, bool isToggle);
    void styleComboBox(juce::ComboBox& box);
    void refreshFromARA();
    void scheduleReRender();
    void triggerReRenderNow();

    // Note edit history & structural editing
    void pushUndoSnapshot();
    void performUndo();
    void performRedo();
    void performSplitSelected();
    void performGlueSelected();
    void resetSelectedNote();
    void nudgeSelectedNote(float deltaSemitones);
    void updateHistoryButtonStates();
    void updateInspectorTabVisibility();
    void syncNoteInspectorControls();
    void applyNoteOverridesFromUI();
    void applyHarmonyPreset(int presetIdx);
    void captureABSnapshot(int slot);
    void recallABSnapshot(int slot);
    void applyNotesToControllerAndRender();
    int getKeyRoot() const noexcept;
    int getScaleMode() const noexcept;
    HarmonySettings readHarmonySettings() const noexcept;

    LuaTuningARADocumentController* getSpecialisedController() const noexcept;
    juce::ARAAudioSource* getActiveAudioSource() const noexcept;

    struct LayoutMetrics {
        int topBarH = 38;
        int rulerH = 26;
        int keyRailW = 54;
        int inspectorW = 248;
        int minimapH = 54;
        int gridX = 54;
        int gridY = 64;
        int gridW = 500;
        int gridH = 280;
        int minimapY = 344;
    };
    LayoutMetrics computeMetrics() const noexcept;
    int hitTestNoteId(juce::Point<int> pos) const noexcept;
    float midiToY(float midi, const LayoutMetrics& m) const noexcept;
    float yToMidi(float y, const LayoutMetrics& m) const noexcept;
    float timeToX(double t, const LayoutMetrics& m) const noexcept;
    double xToTime(float x, const LayoutMetrics& m) const noexcept;
    void fitMidiRangeToNotes();

    LuaTuningAudioProcessor& processor_;
    VoviousLookAndFeel lnf_;

    // Real cached ARA data for smooth 60fps painting
    AnalyzedSourceData cachedData_;
    const juce::ARAAudioSource* activeSourcePtr_ = nullptr;
    bool araSampleAccessOk_ = false;

    // Undo / Redo note stacks (bounded to 40 steps)
    std::deque<std::vector<luatuning::dsp::VocalNoteEvent>> undoStack_;
    std::deque<std::vector<luatuning::dsp::VocalNoteEvent>> redoStack_;

    // Live playback & debounced re-render sync
    double playheadSec_ = 0.0;
    bool isPlaying_ = false;
    bool renderDirty_ = false;
    int renderCooldownTicks_ = 0;
    int araPollTick_ = 0;
    float lastPitchShiftSt_ = 0.0f;
    float lastFormantShiftSt_ = 0.0f;
    bool lastFormantLock_ = true;
    float lastDriftSmooth_ = 0.38f;
    float lastTransitionMs_ = 65.0f;
    float lastVibratoKeep_ = 0.88f;
    int lastKeyRoot_ = 0;
    int lastScaleMode_ = 0;
    bool lastHThird_ = false;
    bool lastHFifth_ = false;
    bool lastHOctave_ = false;
    bool lastDoubler_ = false;
    float lastHMix_ = 0.35f;
    float lastHSpread_ = 0.65f;
    float lastHFormant_ = 0.0f;
    int inspectorTab_ = 0; // 0 = Tune, 1 = Harmony, 2 = Note
    bool updatingNoteControls_ = false;
    bool draggingRuler_ = false;

    // A/B Compare snapshot state (stores full APVTS + note edits)
    struct ABSnapshot {
        bool valid = false;
        juce::ValueTree apvtsState;
        std::vector<luatuning::dsp::VocalNoteEvent> notes;
    };
    ABSnapshot abSnapshots_[2];
    int activeABSlot_ = 0; // 0 = A, 1 = B

    // View & navigation state
    bool showBlobs_ = true;
    bool showCurve_ = true;
    bool showLabels_ = true;
    bool isFitAll_ = false;
    double viewStartSec_ = 0.0;
    double viewSpanSec_ = 5.0;
    float minMidi_ = 52.0f;
    float maxMidi_ = 68.0f;

    // Note editing & hover state
    int selectedNoteId_ = -1;
    int hoveredNoteId_ = -1;
    int hoveredMidiKey_ = -1;
    int draggingNoteId_ = -1;
    bool dragPushedUndo_ = false;
    float dragStartY_ = 0.0f;
    float dragStartTargetMidi_ = 60.0f;
    bool draggingMinimap_ = false;
    mutable juce::Rectangle<float> noteHudRect_;
    mutable int noteHudNoteId_ = -1;
    mutable int hoveredHudBtn_ = -1; // 0=Snap, 1=Flat, 2=Rst

    // Top toolbar controls
    juce::ComboBox keyBox_;
    juce::ComboBox scaleBox_;
    juce::TextButton detectKeyBtn_ { "Detect" };
    juce::TextButton autoBtn_   { "Auto" };
    juce::TextButton resetBtn_  { "Reset" };
    juce::TextButton undoBtn_   { "Undo" };
    juce::TextButton redoBtn_   { "Redo" };
    juce::TextButton splitBtn_  { "Split" };
    juce::TextButton glueBtn_   { "Glue" };
    juce::TextButton blobsBtn_  { "Blobs" };
    juce::TextButton curveBtn_  { "Curve" };
    juce::TextButton labelsBtn_ { "Labels" };
    juce::TextButton fitBtn_    { "Fit" };

    // Right inspector tab pills
    juce::TextButton tuneTabBtn_    { "Tune" };
    juce::TextButton harmonyTabBtn_ { "Harmony" };
    juce::TextButton noteTabBtn_    { "Note" };

    // Right inspector APVTS controls (Tune tab)
    juce::Slider pitchShiftSlider_;
    juce::Slider formantShiftSlider_;
    juce::Slider correctionSlider_;
    juce::Slider driftSmoothSlider_;
    juce::Slider transitionMsSlider_;
    juce::Slider vibratoKeepSlider_;
    juce::ToggleButton formantLockToggle_ { "Formant Lock" };
    juce::ToggleButton bypassToggle_ { "Bypass" };

    // Right inspector APVTS controls (Harmony tab)
    juce::ToggleButton hThirdToggle_   { "3rd Up" };
    juce::ToggleButton hFifthToggle_   { "5th Up" };
    juce::ToggleButton hOctaveToggle_  { "Octave" };
    juce::ToggleButton doublerToggle_  { "Doubler" };
    juce::Slider hMixSlider_;
    juce::Slider hSpreadSlider_;
    juce::Slider hFormantSlider_;
    juce::TextButton hPresetOffBtn_    { "Off" };
    juce::TextButton hPresetDblBtn_    { "Wide Dbl" };
    juce::TextButton hPresetTriadBtn_  { "3rd+5th" };
    juce::TextButton hPresetChoirBtn_  { "Choir" };

    // Right inspector per-note override controls (Note tab, persisted in .cpr v2)
    juce::Slider noteDriftSlider_;
    juce::Slider noteVibSlider_;
    juce::Slider noteFormantSlider_;
    juce::Slider noteGainSlider_;
    juce::TextButton resetNoteBtn_ { "Reset Note" };

    // Always-visible footer A/B snapshot buttons
    juce::TextButton abABtn_ { "A" };
    juce::TextButton abBBtn_ { "B" };

    using SliderAttachment = juce::AudioProcessorValueTreeState::SliderAttachment;
    using ButtonAttachment = juce::AudioProcessorValueTreeState::ButtonAttachment;
    using ComboBoxAttachment = juce::AudioProcessorValueTreeState::ComboBoxAttachment;

    std::unique_ptr<ComboBoxAttachment> keyAttach_;
    std::unique_ptr<ComboBoxAttachment> scaleAttach_;
    std::unique_ptr<SliderAttachment> pitchShiftAttach_;
    std::unique_ptr<SliderAttachment> formantShiftAttach_;
    std::unique_ptr<SliderAttachment> correctionAttach_;
    std::unique_ptr<SliderAttachment> driftSmoothAttach_;
    std::unique_ptr<SliderAttachment> transitionMsAttach_;
    std::unique_ptr<SliderAttachment> vibratoKeepAttach_;
    std::unique_ptr<ButtonAttachment> formantLockAttach_;
    std::unique_ptr<ButtonAttachment> bypassAttach_;
    std::unique_ptr<ButtonAttachment> hThirdAttach_;
    std::unique_ptr<ButtonAttachment> hFifthAttach_;
    std::unique_ptr<ButtonAttachment> hOctaveAttach_;
    std::unique_ptr<ButtonAttachment> doublerAttach_;
    std::unique_ptr<SliderAttachment> hMixAttach_;
    std::unique_ptr<SliderAttachment> hSpreadAttach_;
    std::unique_ptr<SliderAttachment> hFormantAttach_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(LuaTuningAudioProcessorEditor)
};
`;

  const pluginEditorCpp = `#include "PluginEditor.h"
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
// LuaTuningAudioProcessorEditor
// ============================================================================
LuaTuningAudioProcessorEditor::LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p)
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

LuaTuningAudioProcessorEditor::~LuaTuningAudioProcessorEditor() {
    stopTimer();
    setLookAndFeel(nullptr);
}

void LuaTuningAudioProcessorEditor::styleToolButton(juce::TextButton& btn, bool isToggle) {
    btn.setClickingTogglesState(isToggle);
    btn.setWantsKeyboardFocus(false);
    addAndMakeVisible(btn);
}

void LuaTuningAudioProcessorEditor::styleComboBox(juce::ComboBox& box) {
    box.setJustificationType(juce::Justification::centredLeft);
    box.setWantsKeyboardFocus(false);
    addAndMakeVisible(box);
}

void LuaTuningAudioProcessorEditor::styleSlider(juce::Slider& slider, const juce::String& suffix) {
    slider.setSliderStyle(juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle(juce::Slider::TextBoxRight, false, 48, 17);
    slider.setTextValueSuffix(suffix);
    slider.setWantsKeyboardFocus(false);
    addAndMakeVisible(slider);
}

int LuaTuningAudioProcessorEditor::getKeyRoot() const noexcept {
    if (auto* p = processor_.getAPVTS().getRawParameterValue("key_root")) {
        return std::clamp(static_cast<int>(std::round(p->load())), 0, 11);
    }
    return 0;
}

int LuaTuningAudioProcessorEditor::getScaleMode() const noexcept {
    if (auto* p = processor_.getAPVTS().getRawParameterValue("scale_mode")) {
        return std::clamp(static_cast<int>(std::round(p->load())), 0, 2);
    }
    return 0;
}

HarmonySettings LuaTuningAudioProcessorEditor::readHarmonySettings() const noexcept {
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

void LuaTuningAudioProcessorEditor::updateInspectorTabVisibility() {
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

void LuaTuningAudioProcessorEditor::syncNoteInspectorControls() {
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

void LuaTuningAudioProcessorEditor::applyNoteOverridesFromUI() {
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

void LuaTuningAudioProcessorEditor::applyHarmonyPreset(int presetIdx) {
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

void LuaTuningAudioProcessorEditor::captureABSnapshot(int slot) {
    if (slot < 0 || slot > 1) return;
    abSnapshots_[slot].valid = true;
    abSnapshots_[slot].apvtsState = processor_.getAPVTS().copyState();
    abSnapshots_[slot].notes = cachedData_.notes;
}

void LuaTuningAudioProcessorEditor::recallABSnapshot(int slot) {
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

void LuaTuningAudioProcessorEditor::pushUndoSnapshot() {
    if (cachedData_.notes.empty()) return;
    undoStack_.push_back(cachedData_.notes);
    if (undoStack_.size() > 40) undoStack_.pop_front();
    redoStack_.clear();
    updateHistoryButtonStates();
}

void LuaTuningAudioProcessorEditor::updateHistoryButtonStates() {
    undoBtn_.setEnabled(!undoStack_.empty());
    redoBtn_.setEnabled(!redoStack_.empty());
    const bool hasSel = (selectedNoteId_ >= 0);
    splitBtn_.setEnabled(hasSel);
    glueBtn_.setEnabled(hasSel && cachedData_.notes.size() >= 2);
}

void LuaTuningAudioProcessorEditor::applyNotesToControllerAndRender() {
    if (auto* ctrl = getSpecialisedController()) {
        if (auto* src = getActiveAudioSource()) {
            ctrl->replaceNotes(src, cachedData_.notes);
        }
    }
    updateHistoryButtonStates();
    triggerReRenderNow();
    repaint();
}

void LuaTuningAudioProcessorEditor::performUndo() {
    if (undoStack_.empty()) return;
    redoStack_.push_back(cachedData_.notes);
    if (redoStack_.size() > 40) redoStack_.pop_front();
    cachedData_.notes = undoStack_.back();
    undoStack_.pop_back();
    applyNotesToControllerAndRender();
}

void LuaTuningAudioProcessorEditor::performRedo() {
    if (redoStack_.empty()) return;
    undoStack_.push_back(cachedData_.notes);
    if (undoStack_.size() > 40) undoStack_.pop_front();
    cachedData_.notes = redoStack_.back();
    redoStack_.pop_back();
    applyNotesToControllerAndRender();
}

void LuaTuningAudioProcessorEditor::performSplitSelected() {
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

    auto calcMedian = [](const std::vector<luatuning::dsp::PitchFrame>& c, float fallback) {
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

void LuaTuningAudioProcessorEditor::performGlueSelected() {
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
              [](const luatuning::dsp::PitchFrame& a, const luatuning::dsp::PitchFrame& b) {
                  return a.timeSec < b.timeSec;
              });

    selectedNoteId_ = merged.id;
    cachedData_.notes[static_cast<size_t>(firstIdx)] = std::move(merged);
    cachedData_.notes.erase(cachedData_.notes.begin() + secondIdx);
    applyNotesToControllerAndRender();
}

void LuaTuningAudioProcessorEditor::resetSelectedNote() {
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

void LuaTuningAudioProcessorEditor::nudgeSelectedNote(float deltaSemitones) {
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

void LuaTuningAudioProcessorEditor::scheduleReRender() {
    renderDirty_ = true;
    renderCooldownTicks_ = 3; // ~120ms debounce so slider drags stay buttery smooth
}

void LuaTuningAudioProcessorEditor::triggerReRenderNow() {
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

void LuaTuningAudioProcessorEditor::timerCallback() {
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

LuaTuningAudioProcessorEditor::LayoutMetrics LuaTuningAudioProcessorEditor::computeMetrics() const noexcept {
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

void LuaTuningAudioProcessorEditor::mouseMove(const juce::MouseEvent& e) {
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

void LuaTuningAudioProcessorEditor::mouseExit(const juce::MouseEvent&) {
    if (hoveredNoteId_ != -1 || hoveredMidiKey_ != -1 || hoveredHudBtn_ != -1) {
        hoveredNoteId_ = -1;
        hoveredMidiKey_ = -1;
        hoveredHudBtn_ = -1;
        repaint();
    }
}

void LuaTuningAudioProcessorEditor::mouseDown(const juce::MouseEvent& e) {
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
                                       ? LuaTuningARADocumentController::snapMidiToScale(n.targetMidi, getKeyRoot(), sm)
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

void LuaTuningAudioProcessorEditor::mouseDrag(const juce::MouseEvent& e) {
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
                           ? LuaTuningARADocumentController::snapMidiToScale(nextMidi, getKeyRoot(), sm)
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

void LuaTuningAudioProcessorEditor::mouseUp(const juce::MouseEvent&) {
    if (draggingNoteId_ >= 0 && dragPushedUndo_) {
        triggerReRenderNow();
    }
    draggingNoteId_ = -1;
    dragPushedUndo_ = false;
    draggingMinimap_ = false;
    draggingRuler_ = false;
}

void LuaTuningAudioProcessorEditor::mouseDoubleClick(const juce::MouseEvent& e) {
    const int hit = hitTestNoteId(e.getPosition());
    if (hit < 0) return;
    for (auto& n : cachedData_.notes) {
        if (n.id == hit) {
            pushUndoSnapshot();
            n.targetMidi = LuaTuningARADocumentController::snapMidiToScale(n.originalMidi, getKeyRoot(), getScaleMode());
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

void LuaTuningAudioProcessorEditor::mouseWheelMove(const juce::MouseEvent& e, const juce::MouseWheelDetails& wheel) {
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

bool LuaTuningAudioProcessorEditor::keyPressed(const juce::KeyPress& key) {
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

void LuaTuningAudioProcessorEditor::paint(juce::Graphics& g) {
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
    g.drawText(juce::String(juce::CharPointer_UTF8("L\\xE1\\xBB\\xAD" "aTuning v")) + luatuning::config::kPluginVersion,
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
        const bool inScale = LuaTuningARADocumentController::isMidiInScale(midi, keyRoot, scaleMode);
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
                                     ? LuaTuningARADocumentController::diatonicShiftMidi(n.targetMidi, degStep, harm.keyRoot, harm.scaleMode)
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
                                             !LuaTuningARADocumentController::isMidiInScale(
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
                const float hm = LuaTuningARADocumentController::diatonicShiftMidi(displayMidi, 2, harm.keyRoot, harm.scaleMode);
                const float hNorm = std::clamp((maxMidi_ - hm) / std::max(1.0f, maxMidi_ - minMidi_), 0.0f, 1.0f);
                const float hmy = static_cast<float>(m.minimapY + 6) + hNorm * static_cast<float>(m.minimapH - 12);
                g.setColour(juce::Colour(0x6638bdf8));
                g.fillRoundedRectangle(mx, hmy - 1.5f, mw, 2.5f, 1.0f);
            }
            if (!bypassOn && harm.mix01 > 0.01f && harm.fifth) {
                const float hm = LuaTuningARADocumentController::diatonicShiftMidi(displayMidi, 4, harm.keyRoot, harm.scaleMode);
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

    const juce::String dotSep(juce::CharPointer_UTF8(" \\xC2\\xB7 "));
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

void LuaTuningAudioProcessorEditor::resized() {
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
`;

  const araControllerH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <vector>
#include "AudioEngine/PitchDetector.h"
#include "AudioEngine/PSOLAShifter.h"

struct AnalyzedSourceData {
    std::vector<luatuning::dsp::VocalNoteEvent> notes;
    std::vector<float> waveformPeaks;
    double durationSec = 0.0;
    double sampleRate = 44100.0;
};

struct HarmonySettings {
    bool third = false;
    bool fifth = false;
    bool octave = false;
    bool doubler = false;
    float mix01 = 0.35f;
    float spread01 = 0.65f;
    float formantSt = 0.0f;
    int keyRoot = 0;
    int scaleMode = 0;

    bool anyActive() const noexcept {
        return mix01 > 0.005f && (third || fifth || octave || doubler);
    }
};

struct RenderSnapshot {
    std::shared_ptr<const std::vector<float>> drySamples;
    std::shared_ptr<const std::vector<float>> tunedSamples;
    std::shared_ptr<const std::vector<float>> tunedRightSamples;
    double sampleRate = 44100.0;
    int numSamples = 0;
};

class LuaTuningARADocumentController;

class LuaTuningARAPlaybackRenderer : public juce::ARAPlaybackRenderer {
public:
    LuaTuningARAPlaybackRenderer(ARA::PlugIn::DocumentController* documentController,
                              LuaTuningARADocumentController* ownerController);
    ~LuaTuningARAPlaybackRenderer() override = default;

    void prepareToPlay(double sampleRate,
                       int maximumSamplesPerBlock,
                       int numChannels,
                       juce::AudioProcessor::ProcessingPrecision precision,
                       AlwaysNonRealtime alwaysNonRealtime) override;

    void releaseResources() override;

    bool processBlock(juce::AudioBuffer<float>& buffer,
                      juce::AudioProcessor::Realtime realtime,
                      const juce::AudioPlayHead::PositionInfo& positionInfo) noexcept override;

    void setBypass(bool bypass) noexcept { bypass_.store(bypass, std::memory_order_relaxed); }

    double getLivePlayheadSec() const noexcept { return livePlayheadSec_.load(std::memory_order_relaxed); }
    bool getLiveIsPlaying() const noexcept { return liveIsPlaying_.load(std::memory_order_relaxed); }

private:
    LuaTuningARADocumentController* owner_ = nullptr;
    double currentSampleRate_ = 44100.0;
    std::atomic<bool> bypass_ { false };
    std::atomic<double> livePlayheadSec_ { 0.0 };
    std::atomic<bool> liveIsPlaying_ { false };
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
    void setNoteOverrides(const juce::ARAAudioSource* src,
                          int noteId,
                          float vibratoScale,
                          float formantShiftSt,
                          float gainDb,
                          float driftFlatten = 0.0f);
    void applyAutoCorrection(const juce::ARAAudioSource* src,
                             float correctionAmount01,
                             int keyRoot = 0,
                             int scaleMode = 0);
    void resetNotes(const juce::ARAAudioSource* src);
    void replaceNotes(const juce::ARAAudioSource* src,
                      const std::vector<luatuning::dsp::VocalNoteEvent>& notes);

    static bool isMidiInScale(int midi, int keyRoot, int scaleMode) noexcept {
        if (scaleMode == 0) return true;
        const int rel = (((midi - keyRoot) % 12) + 12) % 12;
        if (scaleMode == 1) {
            // Major: 0, 2, 4, 5, 7, 9, 11
            return rel == 0 || rel == 2 || rel == 4 || rel == 5 || rel == 7 || rel == 9 || rel == 11;
        }
        // Natural Minor: 0, 2, 3, 5, 7, 8, 10
        return rel == 0 || rel == 2 || rel == 3 || rel == 5 || rel == 7 || rel == 8 || rel == 10;
    }

    static float snapMidiToScale(float midi, int keyRoot, int scaleMode) noexcept {
        const float rounded = std::round(midi);
        if (scaleMode == 0) return std::clamp(rounded, 36.0f, 88.0f);
        int bestMidi = static_cast<int>(rounded);
        float bestDist = 100.0f;
        for (int delta = -2; delta <= 2; ++delta) {
            const int candidate = static_cast<int>(rounded) + delta;
            if (!isMidiInScale(candidate, keyRoot, scaleMode)) continue;
            const float d = std::abs(static_cast<float>(candidate) - midi);
            if (d < bestDist) {
                bestDist = d;
                bestMidi = candidate;
            }
        }
        return std::clamp(static_cast<float>(bestMidi), 36.0f, 88.0f);
    }

    static float diatonicShiftMidi(float midi, int degreeSteps, int keyRoot, int scaleMode) noexcept {
        if (scaleMode == 0) {
            // Chromatic fallback: degreeSteps=2 -> Maj 3rd (+4), degreeSteps=4 -> 5th (+7)
            const float semi = (degreeSteps == 2) ? 4.0f : (degreeSteps == 4 ? 7.0f : static_cast<float>(degreeSteps) * 2.0f);
            return std::clamp(midi + semi, 36.0f, 92.0f);
        }
        static constexpr int kMajor[7] = { 0, 2, 4, 5, 7, 9, 11 };
        static constexpr int kMinor[7] = { 0, 2, 3, 5, 7, 8, 10 };
        const int* scale = (scaleMode == 1) ? kMajor : kMinor;

        const float snapped = snapMidiToScale(midi, keyRoot, scaleMode);
        const float centsOffset = midi - snapped;
        const int baseMidi = static_cast<int>(std::round(snapped));
        const int rel = (((baseMidi - keyRoot) % 12) + 12) % 12;
        int degIdx = 0;
        for (int i = 0; i < 7; ++i) {
            if (scale[i] == rel) { degIdx = i; break; }
        }
        const int oct = (baseMidi - keyRoot - rel) / 12;
        int newDeg = degIdx + degreeSteps;
        int newOct = oct;
        while (newDeg >= 7) { newDeg -= 7; ++newOct; }
        while (newDeg < 0)  { newDeg += 7; --newOct; }
        const float shifted = static_cast<float>(keyRoot + newOct * 12 + scale[newDeg]) + centsOffset;
        return std::clamp(shifted, 36.0f, 92.0f);
    }

    // Krumhansl-Schmuckler pitch-class profile key detection over voiced notes
    bool detectKeyAndScale(const juce::ARAAudioSource* src, int& outKeyRoot, int& outScaleMode) const;

    // Offline message-thread re-render producing lock-free-safe stereo audio snapshot for Cubase playback
    void reRenderSource(const juce::ARAAudioSource* src,
                        float globalPitchShiftSt,
                        float globalFormantShiftSt,
                        bool formantLock,
                        float driftSmooth01 = 0.0f,
                        float transitionMs = 65.0f,
                        float vibratoKeep = 1.0f,
                        const HarmonySettings& harmony = {});

    // Lightweight snapshot fetch for real-time audio thread (never allocates or blocks long)
    bool tryCopyRenderSnapshot(const juce::ARAAudioSource* src,
                               const float*& outDryPtr,
                               const float*& outTunedLPtr,
                               const float*& outTunedRPtr,
                               int& outNumSamples,
                               double& outSampleRate,
                               bool bypass) const noexcept;

    // Keeps retired buffers alive briefly so audio thread never hits use-after-free or deallocates
    void collectGarbageSnapshots();

    double getLastPlaybackTimeSec() const noexcept { return lastPlayheadSec_.load(std::memory_order_relaxed); }
    bool getLastIsPlaying() const noexcept { return lastIsPlaying_.load(std::memory_order_relaxed); }
    void updatePlaybackState(double sec, bool playing) noexcept {
        lastPlayheadSec_.store(sec, std::memory_order_relaxed);
        lastIsPlaying_.store(playing, std::memory_order_relaxed);
    }

protected:
    juce::ARAPlaybackRenderer* doCreatePlaybackRenderer() noexcept override;

private:
    struct SavedNoteEdit {
        double startSec = 0.0;
        float targetMidi = 60.0f;
        float vibratoScale = 1.0f;
        float formantShiftSt = 0.0f;
        float gainDb = 0.0f;
        float driftFlatten = 0.0f;
    };

    struct SourceEntry {
        AnalyzedSourceData uiData;
        std::shared_ptr<const std::vector<float>> drySamples;
        juce::String persistentId;
    };

    std::unordered_map<const juce::ARAAudioSource*, SourceEntry> analysisCache_;
    std::unordered_map<std::string, std::vector<SavedNoteEdit>> pendingEdits_;
    mutable std::mutex cacheMutex_;

    std::unordered_map<const juce::ARAAudioSource*, RenderSnapshot> renderSnapshots_;
    mutable juce::SpinLock snapshotLock_;
    std::vector<std::shared_ptr<const std::vector<float>>> retiredBuffers_;
    std::mutex retiredMutex_;

    std::atomic<double> lastPlayheadSec_ { 0.0 };
    std::atomic<bool> lastIsPlaying_ { false };
};
`;

  const araControllerCpp = `#include "ARADocumentController.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <cmath>

// ============================================================================
// LuaTuningARAPlaybackRenderer — Real-time tuned vocal playback in Cubase ARA 2
// ============================================================================
LuaTuningARAPlaybackRenderer::LuaTuningARAPlaybackRenderer(ARA::PlugIn::DocumentController* documentController,
                                                     LuaTuningARADocumentController* ownerController)
    : juce::ARAPlaybackRenderer(documentController),
      owner_(ownerController) {}

void LuaTuningARAPlaybackRenderer::prepareToPlay(double sampleRate,
                                              int /*maximumSamplesPerBlock*/,
                                              int /*numChannels*/,
                                              juce::AudioProcessor::ProcessingPrecision /*precision*/,
                                              AlwaysNonRealtime /*alwaysNonRealtime*/) {
    currentSampleRate_ = (sampleRate > 0.0) ? sampleRate : 44100.0;
}

void LuaTuningARAPlaybackRenderer::releaseResources() {
    liveIsPlaying_.store(false, std::memory_order_relaxed);
}

bool LuaTuningARAPlaybackRenderer::processBlock(juce::AudioBuffer<float>& buffer,
                                             juce::AudioProcessor::Realtime /*realtime*/,
                                             const juce::AudioPlayHead::PositionInfo& positionInfo) noexcept {
    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    buffer.clear();

    if (numSamples <= 0 || numChannels <= 0) return true;

    const auto timeInSamplesOpt = positionInfo.getTimeInSamples();
    const bool isPlaying = positionInfo.getIsPlaying();
    liveIsPlaying_.store(isPlaying, std::memory_order_relaxed);

    if (!timeInSamplesOpt.hasValue()) return true;

    const juce::int64 blockStartSample = *timeInSamplesOpt;
    const juce::int64 blockEndSample = blockStartSample + numSamples;
    const double blockStartSec = static_cast<double>(blockStartSample) / currentSampleRate_;
    const double blockEndSec = static_cast<double>(blockEndSample) / currentSampleRate_;

    const bool bypass = bypass_.load(std::memory_order_relaxed);
    const auto& regions = getPlaybackRegions();
    if (regions.empty()) {
        livePlayheadSec_.store(blockStartSec, std::memory_order_relaxed);
        if (owner_ != nullptr) owner_->updatePlaybackState(blockStartSec, isPlaying);
        return true;
    }

    bool updatedPlayhead = false;
    for (auto* region : regions) {
        if (region == nullptr) continue;

        const auto timeRange = region->getTimeRange();
        const double regStartPlayback = timeRange.getStart();
        const double regEndPlayback = timeRange.getEnd();

        if (!updatedPlayhead && blockStartSec >= regStartPlayback - 0.05 && blockStartSec <= regEndPlayback + 0.05) {
            const double relSec = std::max(0.0, blockStartSec - regStartPlayback);
            livePlayheadSec_.store(relSec, std::memory_order_relaxed);
            if (owner_ != nullptr) owner_->updatePlaybackState(relSec, isPlaying);
            updatedPlayhead = true;
        }

        if (blockEndSec <= regStartPlayback || blockStartSec >= regEndPlayback) continue;

        auto* mod = region->getAudioModification();
        if (mod == nullptr) continue;
        auto* src = static_cast<juce::ARAAudioSource*>(mod->getAudioSource());
        if (src == nullptr || owner_ == nullptr) continue;

        const float* dryPtr = nullptr;
        const float* tunedLPtr = nullptr;
        const float* tunedRPtr = nullptr;
        int cachedLen = 0;
        double srcRate = currentSampleRate_;
        const bool hasSnap = owner_->tryCopyRenderSnapshot(src, dryPtr, tunedLPtr, tunedRPtr, cachedLen, srcRate, bypass);
        const double modOffsetSec = region->getStartInAudioModificationTime();

        if (!hasSnap || cachedLen <= 1) {
            if (src->isSampleAccessEnabled()) {
                juce::ARAAudioSourceReader dryReader(src);
                if (dryReader.isValid()) {
                    const double startModSec = modOffsetSec + std::max(0.0, blockStartSec - regStartPlayback);
                    const juce::int64 readStart = static_cast<juce::int64>(std::max(0.0, startModSec * dryReader.sampleRate));
                    const int dstOffset = static_cast<int>(std::max(0.0, (regStartPlayback - blockStartSec) * currentSampleRate_));
                    const int count = std::min(numSamples - dstOffset,
                                               static_cast<int>(std::max(0.0, (regEndPlayback - std::max(blockStartSec, regStartPlayback)) * currentSampleRate_)));
                    if (count > 0 && readStart < dryReader.lengthInSamples) {
                        dryReader.read(&buffer, dstOffset, count, readStart, true, numChannels > 1);
                    }
                }
            }
            continue;
        }

        const float* readLPtr = (bypass || tunedLPtr == nullptr) ? dryPtr : tunedLPtr;
        const float* readRPtr = (bypass || tunedRPtr == nullptr) ? readLPtr : tunedRPtr;
        if (readLPtr == nullptr) continue;

        const double rateRatio = srcRate / currentSampleRate_;

        for (int i = 0; i < numSamples; ++i) {
            const double tHost = blockStartSec + static_cast<double>(i) / currentSampleRate_;
            if (tHost < regStartPlayback || tHost >= regEndPlayback) continue;

            const double tMod = modOffsetSec + (tHost - regStartPlayback);
            const double srcPos = tMod * srcRate;
            if (srcPos < 0.0 || srcPos >= static_cast<double>(cachedLen - 1)) continue;

            const int idx = static_cast<int>(srcPos);
            const float frac = static_cast<float>(srcPos - static_cast<double>(idx));
            const bool exactRate = (std::abs(rateRatio - 1.0) < 1e-5);
            const float sL = exactRate
                                 ? readLPtr[idx]
                                 : (readLPtr[idx] + (readLPtr[idx + 1] - readLPtr[idx]) * frac);
            const float sR = (readRPtr == readLPtr)
                                 ? sL
                                 : (exactRate
                                        ? readRPtr[idx]
                                        : (readRPtr[idx] + (readRPtr[idx + 1] - readRPtr[idx]) * frac));

            if (numChannels >= 2) {
                buffer.addSample(0, i, sL);
                buffer.addSample(1, i, sR);
                for (int ch = 2; ch < numChannels; ++ch) {
                    buffer.addSample(ch, i, 0.5f * (sL + sR));
                }
            } else {
                buffer.addSample(0, i, 0.5f * (sL + sR));
            }
        }
    }

    if (!updatedPlayhead && !regions.empty() && regions.front() != nullptr) {
        const double relSec = std::max(0.0, blockStartSec - regions.front()->getTimeRange().getStart());
        livePlayheadSec_.store(relSec, std::memory_order_relaxed);
        if (owner_ != nullptr) owner_->updatePlaybackState(relSec, isPlaying);
    }

    return true;
}

// ============================================================================
// LuaTuningARADocumentController
// ============================================================================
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

    // Safely cap analysis & ARA render buffer at 45 seconds so large Cubase clips analyze rapidly
    const juce::int64 maxSamples = static_cast<juce::int64>(sr * 45.0);
    const int numSamples = static_cast<int>(std::min(totalSamples, maxSamples));

    juce::ARAAudioSourceReader reader(audioSource);
    if (!reader.isValid()) return;

    juce::AudioBuffer<float> mono(1, numSamples);
    mono.clear();
    if (!reader.read(&mono, 0, numSamples, 0, true, false)) return;

    const float* data = mono.getReadPointer(0);

    // Keep immutable dry mono copy for fast offline PSOLA re-renders & lock-free bypass
    auto dryVec = std::make_shared<std::vector<float>>(data, data + numSamples);

    // Build normalized waveform peaks (up to 600 buckets) for ghost waveform rendering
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

    // Match Web Studio high-resolution YIN parameters (~5.8ms hop at 44.1kHz)
    luatuning::dsp::PitchDetector detector(sr, 1536, 256);
    auto notes = detector.segmentBuffer({ data, static_cast<size_t>(numSamples) });

    SourceEntry entry;
    entry.uiData.notes = std::move(notes);
    entry.uiData.waveformPeaks = std::move(peaks);
    entry.uiData.durationSec = static_cast<double>(numSamples) / sr;
    entry.uiData.sampleRate = sr;
    entry.drySamples = dryVec;

    const std::string& rawId = audioSource->getPersistentID();
    entry.persistentId = !rawId.empty()
                             ? juce::String::fromUTF8(rawId.c_str())
                             : ("samples_" + juce::String(totalSamples));

    // Apply any restored Cubase .cpr note edits saved prior to analysis
    {
        std::scoped_lock lock(cacheMutex_);
        const std::string key = entry.persistentId.toStdString();
        auto ped = pendingEdits_.find(key);
        if (ped != pendingEdits_.end()) {
            for (const auto& saved : ped->second) {
                for (auto& n : entry.uiData.notes) {
                    if (std::abs(n.startSec - saved.startSec) < 0.08) {
                        n.targetMidi = std::clamp(saved.targetMidi, 36.0f, 88.0f);
                        n.vibratoScale = std::clamp(saved.vibratoScale, 0.0f, 1.5f);
                        n.formantShiftSt = std::clamp(saved.formantShiftSt, -6.0f, 6.0f);
                        n.gainDb = std::clamp(saved.gainDb, -12.0f, 12.0f);
                        n.driftFlatten = std::clamp(saved.driftFlatten, 0.0f, 1.0f);
                        break;
                    }
                }
            }
            pendingEdits_.erase(ped);
        }
        analysisCache_[audioSource] = std::move(entry);
    }

    // Seed initial dry=tuned snapshot so playback works immediately before first edit
    RenderSnapshot snap;
    snap.drySamples = dryVec;
    snap.tunedSamples = dryVec;
    snap.tunedRightSamples = dryVec;
    snap.sampleRate = sr;
    snap.numSamples = numSamples;
    {
        const juce::SpinLock::ScopedLockType sl(snapshotLock_);
        renderSnapshots_[audioSource] = std::move(snap);
    }
}

const std::vector<luatuning::dsp::VocalNoteEvent>*
LuaTuningARADocumentController::getNotesForSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    return (it != analysisCache_.end()) ? &it->second.uiData.notes : nullptr;
}

AnalyzedSourceData LuaTuningARADocumentController::copyAnalyzedSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return {};
    return it->second.uiData;
}

void LuaTuningARADocumentController::setNoteTargetMidi(const juce::ARAAudioSource* src, int noteId, float targetMidi) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        if (n.id == noteId) {
            n.targetMidi = std::clamp(targetMidi, 36.0f, 88.0f);
            break;
        }
    }
}

void LuaTuningARADocumentController::setNoteOverrides(const juce::ARAAudioSource* src,
                                                   int noteId,
                                                   float vibratoScale,
                                                   float formantShiftSt,
                                                   float gainDb,
                                                   float driftFlatten) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        if (n.id == noteId) {
            n.vibratoScale = std::clamp(vibratoScale, 0.0f, 1.5f);
            n.formantShiftSt = std::clamp(formantShiftSt, -6.0f, 6.0f);
            n.gainDb = std::clamp(gainDb, -12.0f, 12.0f);
            n.driftFlatten = std::clamp(driftFlatten, 0.0f, 1.0f);
            break;
        }
    }
}

void LuaTuningARADocumentController::applyAutoCorrection(const juce::ARAAudioSource* src,
                                                      float correctionAmount01,
                                                      int keyRoot,
                                                      int scaleMode) {
    const float amt = std::clamp(correctionAmount01, 0.0f, 1.0f);
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        if (n.isUnvoiced) continue;
        const float snapped = snapMidiToScale(n.originalMidi, keyRoot, scaleMode);
        n.targetMidi = n.originalMidi + (snapped - n.originalMidi) * amt;
    }
}

void LuaTuningARADocumentController::resetNotes(const juce::ARAAudioSource* src) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        n.targetMidi = n.originalMidi;
        n.vibratoScale = 1.0f;
        n.formantShiftSt = 0.0f;
        n.gainDb = 0.0f;
        n.driftFlatten = 0.0f;
    }
}

void LuaTuningARADocumentController::replaceNotes(const juce::ARAAudioSource* src,
                                               const std::vector<luatuning::dsp::VocalNoteEvent>& notes) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    it->second.uiData.notes = notes;
}

bool LuaTuningARADocumentController::detectKeyAndScale(const juce::ARAAudioSource* src,
                                                    int& outKeyRoot,
                                                    int& outScaleMode) const {
    std::vector<luatuning::dsp::VocalNoteEvent> notesCopy;
    {
        std::scoped_lock lock(cacheMutex_);
        auto it = analysisCache_.find(src);
        if (it == analysisCache_.end() || it->second.uiData.notes.empty()) return false;
        notesCopy = it->second.uiData.notes;
    }

    double hist[12] = {};
    double totalWeight = 0.0;
    for (const auto& n : notesCopy) {
        if (n.isUnvoiced) continue;
        const double dur = std::max(0.02, n.endSec - n.startSec);
        const int pc = ((static_cast<int>(std::round(n.originalMidi)) % 12) + 12) % 12;
        hist[pc] += dur;
        totalWeight += dur;
    }
    if (totalWeight < 0.25) return false;

    // Krumhansl-Schmuckler tonal hierarchy weights
    static constexpr double kMajorProf[12] = { 6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88 };
    static constexpr double kMinorProf[12] = { 6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17 };

    auto pearson = [&](const double* prof, int root) {
        double meanH = 0.0, meanP = 0.0;
        for (int i = 0; i < 12; ++i) {
            meanH += hist[i];
            meanP += prof[i];
        }
        meanH /= 12.0;
        meanP /= 12.0;
        double num = 0.0, denH = 0.0, denP = 0.0;
        for (int i = 0; i < 12; ++i) {
            const double dh = hist[(i + root) % 12] - meanH;
            const double dp = prof[i] - meanP;
            num += dh * dp;
            denH += dh * dh;
            denP += dp * dp;
        }
        const double den = std::sqrt(denH * denP);
        return (den > 1e-9) ? (num / den) : -1.0;
    };

    double bestScore = -2.0;
    int bestRoot = 0;
    int bestMode = 1;
    for (int root = 0; root < 12; ++root) {
        const double sMaj = pearson(kMajorProf, root);
        if (sMaj > bestScore) { bestScore = sMaj; bestRoot = root; bestMode = 1; }
        const double sMin = pearson(kMinorProf, root);
        if (sMin > bestScore) { bestScore = sMin; bestRoot = root; bestMode = 2; }
    }
    outKeyRoot = bestRoot;
    outScaleMode = bestMode;
    return true;
}

void LuaTuningARADocumentController::reRenderSource(const juce::ARAAudioSource* src,
                                                 float globalPitchShiftSt,
                                                 float globalFormantShiftSt,
                                                 bool formantLock,
                                                 float driftSmooth01,
                                                 float transitionMs,
                                                 float vibratoKeep,
                                                 const HarmonySettings& harmony) {
    if (src == nullptr) return;
    std::shared_ptr<const std::vector<float>> dry;
    std::vector<luatuning::dsp::VocalNoteEvent> notesCopy;
    double sr = 44100.0;
    {
        std::scoped_lock lock(cacheMutex_);
        auto it = analysisCache_.find(src);
        if (it == analysisCache_.end() || !it->second.drySamples || it->second.drySamples->empty()) return;
        dry = it->second.drySamples;
        notesCopy = it->second.uiData.notes;
        sr = it->second.uiData.sampleRate;
    }

    const int nSamples = static_cast<int>(dry->size());
    auto renderedL = std::make_shared<std::vector<float>>(static_cast<size_t>(nSamples), 0.0f);
    std::shared_ptr<std::vector<float>> renderedR = renderedL;

    luatuning::dsp::PSOLAShifter shifter;
    shifter.prepare(sr, 512);
    shifter.renderRegion(dry->data(),
                         renderedL->data(),
                         nSamples,
                         0.0,
                         notesCopy,
                         formantLock,
                         false,
                         globalPitchShiftSt,
                         globalFormantShiftSt,
                         driftSmooth01,
                         transitionMs,
                         vibratoKeep);

    // Optional Stereo Harmony & Haas Vocal Doubler rendering (zero extra cost when disabled)
    if (harmony.anyActive()) {
        renderedR = std::make_shared<std::vector<float>>(*renderedL);
        const float mix = std::clamp(harmony.mix01, 0.0f, 1.0f);
        const float spread = std::clamp(harmony.spread01, 0.0f, 1.0f);
        std::vector<float> voiceBuf(static_cast<size_t>(nSamples), 0.0f);

        auto addPannedVoice = [&](const std::vector<float>& buf, float gain, float pan, int delaySamples, float lpAlpha) {
            const float p = std::clamp(pan, -1.0f, 1.0f);
            const float gL = gain * std::sqrt(0.5f * (1.0f - p));
            const float gR = gain * std::sqrt(0.5f * (1.0f + p));
            float lpState = 0.0f;
            for (int i = 0; i < nSamples; ++i) {
                const int srcIdx = i - delaySamples;
                const float raw = (srcIdx >= 0 && srcIdx < nSamples) ? buf[static_cast<size_t>(srcIdx)] : 0.0f;
                lpState += lpAlpha * (raw - lpState);
                (*renderedL)[static_cast<size_t>(i)] += lpState * gL;
                (*renderedR)[static_cast<size_t>(i)] += lpState * gR;
            }
        };

        auto renderHarmonyVoice = [&](int degStep, float fixedSemi, float voiceGain, float pan, int delayMs, float lpAlpha) {
            auto hNotes = notesCopy;
            for (auto& n : hNotes) {
                if (n.isUnvoiced) continue;
                n.targetMidi = (degStep != 0)
                                   ? diatonicShiftMidi(n.targetMidi, degStep, harmony.keyRoot, harmony.scaleMode)
                                   : std::clamp(n.targetMidi + fixedSemi, 36.0f, 92.0f);
            }
            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(),
                                 voiceBuf.data(),
                                 nSamples,
                                 0.0,
                                 hNotes,
                                 true,
                                 false,
                                 globalPitchShiftSt,
                                 globalFormantShiftSt + harmony.formantSt,
                                 std::min(1.0f, driftSmooth01 + 0.15f),
                                 transitionMs,
                                 vibratoKeep * 0.85f);
            const int delaySamp = static_cast<int>(sr * (static_cast<double>(delayMs) * 0.001));
            addPannedVoice(voiceBuf, voiceGain, pan, delaySamp, lpAlpha);
        };

        if (harmony.doubler) {
            const float haasMs = 9.0f + spread * 12.0f;
            const int haasL = static_cast<int>(sr * (static_cast<double>(haasMs) * 0.001));
            const int haasR = static_cast<int>(sr * (static_cast<double>(haasMs + 4.5f) * 0.001));
            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(), voiceBuf.data(), nSamples, 0.0, notesCopy, true, false,
                                 globalPitchShiftSt + 0.09f, globalFormantShiftSt + 0.25f,
                                 driftSmooth01, transitionMs, vibratoKeep * 0.9f);
            addPannedVoice(voiceBuf, mix * 0.56f, -spread * 0.88f, haasL, 0.52f);

            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(), voiceBuf.data(), nSamples, 0.0, notesCopy, true, false,
                                 globalPitchShiftSt - 0.09f, globalFormantShiftSt - 0.25f,
                                 driftSmooth01, transitionMs, vibratoKeep * 0.9f);
            addPannedVoice(voiceBuf, mix * 0.56f, +spread * 0.88f, haasR, 0.52f);
        }
        if (harmony.third) {
            renderHarmonyVoice(2, 0.0f, mix * 0.62f, -spread * 0.55f, 14, 0.58f);
        }
        if (harmony.fifth) {
            renderHarmonyVoice(4, 0.0f, mix * 0.52f, +spread * 0.55f, 18, 0.55f);
        }
        if (harmony.octave) {
            renderHarmonyVoice(0, -12.0f, mix * 0.48f, 0.0f, 8, 0.44f);
        }

        // Gentle soft-clip limiter to prevent stereo bus clipping when all layers are stacked
        auto softLimit = [](std::vector<float>& buf) {
            for (float& s : buf) {
                const float a = std::abs(s);
                if (a > 0.92f) {
                    const float sign = (s >= 0.0f) ? 1.0f : -1.0f;
                    s = sign * (0.92f + 0.08f * std::tanh((a - 0.92f) * 8.0f));
                }
            }
        };
        softLimit(*renderedL);
        softLimit(*renderedR);
    }

    std::shared_ptr<const std::vector<float>> oldL, oldR;
    {
        const juce::SpinLock::ScopedLockType sl(snapshotLock_);
        auto& snap = renderSnapshots_[src];
        oldL = snap.tunedSamples;
        oldR = snap.tunedRightSamples;
        snap.drySamples = dry;
        snap.tunedSamples = renderedL;
        snap.tunedRightSamples = renderedR;
        snap.sampleRate = sr;
        snap.numSamples = nSamples;
    }

    {
        std::scoped_lock rlock(retiredMutex_);
        if (oldL && oldL != dry) retiredBuffers_.push_back(std::move(oldL));
        if (oldR && oldR != dry && oldR != oldL) retiredBuffers_.push_back(std::move(oldR));
    }
}

bool LuaTuningARADocumentController::tryCopyRenderSnapshot(const juce::ARAAudioSource* src,
                                                        const float*& outDryPtr,
                                                        const float*& outTunedLPtr,
                                                        const float*& outTunedRPtr,
                                                        int& outNumSamples,
                                                        double& outSampleRate,
                                                        bool bypass) const noexcept {
    const juce::SpinLock::ScopedTryLockType sl(snapshotLock_);
    if (!sl.isLocked()) return false;
    auto it = renderSnapshots_.find(src);
    if (it == renderSnapshots_.end()) return false;
    const auto& snap = it->second;
    if (!snap.drySamples || snap.numSamples <= 0) return false;
    outDryPtr = snap.drySamples->data();
    outTunedLPtr = bypass ? outDryPtr : (snap.tunedSamples ? snap.tunedSamples->data() : outDryPtr);
    outTunedRPtr = bypass ? outDryPtr : (snap.tunedRightSamples ? snap.tunedRightSamples->data() : outTunedLPtr);
    outNumSamples = snap.numSamples;
    outSampleRate = snap.sampleRate;
    return true;
}

void LuaTuningARADocumentController::collectGarbageSnapshots() {
    std::vector<std::shared_ptr<const std::vector<float>>> toFree;
    {
        std::scoped_lock rlock(retiredMutex_);
        if (retiredBuffers_.size() <= 4) return;
        const size_t dropCount = retiredBuffers_.size() - 4;
        for (size_t i = 0; i < dropCount; ++i) {
            toFree.push_back(std::move(retiredBuffers_[i]));
        }
        retiredBuffers_.erase(retiredBuffers_.begin(),
                              retiredBuffers_.begin() + static_cast<std::ptrdiff_t>(dropCount));
    }
    // Freed safely on message thread outside locks
}

bool LuaTuningARADocumentController::doRestoreObjectsFromStream(juce::ARAInputStream& input,
                                                             const juce::ARARestoreObjectsFilter*) noexcept {
    try {
        if (input.isExhausted()) return true;
        const juce::int32 magic = input.readInt();
        if (magic != 0x4C545531) return true; // "LTU1"
        const juce::int32 version = input.readInt();
        if (version != 1 && version != 2) return true;

        const int sourceCount = std::clamp(input.readInt(), 0, 512);
        std::scoped_lock lock(cacheMutex_);
        for (int s = 0; s < sourceCount; ++s) {
            if (input.isExhausted()) break;
            const juce::String pid = input.readString();
            const int editCount = std::clamp(input.readInt(), 0, 8192);
            std::vector<SavedNoteEdit> edits;
            edits.reserve(static_cast<size_t>(editCount));
            for (int e = 0; e < editCount; ++e) {
                if (input.isExhausted()) break;
                SavedNoteEdit item;
                item.startSec = input.readDouble();
                item.targetMidi = std::clamp(input.readFloat(), 36.0f, 88.0f);
                if (version >= 2 && !input.isExhausted()) {
                    item.vibratoScale   = std::clamp(input.readFloat(), 0.0f, 1.5f);
                    item.formantShiftSt = std::clamp(input.readFloat(), -6.0f, 6.0f);
                    item.gainDb         = std::clamp(input.readFloat(), -12.0f, 12.0f);
                    item.driftFlatten   = std::clamp(input.readFloat(), 0.0f, 1.0f);
                }
                edits.push_back(item);
            }

            if (pid.isEmpty() || edits.empty()) continue;

            // Apply immediately if this source is already analyzed; otherwise queue in pendingEdits_
            bool applied = false;
            for (auto& kv : analysisCache_) {
                if (kv.second.persistentId == pid) {
                    for (const auto& saved : edits) {
                        for (auto& n : kv.second.uiData.notes) {
                            if (std::abs(n.startSec - saved.startSec) < 0.08) {
                                n.targetMidi = saved.targetMidi;
                                n.vibratoScale = saved.vibratoScale;
                                n.formantShiftSt = saved.formantShiftSt;
                                n.gainDb = saved.gainDb;
                                n.driftFlatten = saved.driftFlatten;
                                break;
                            }
                        }
                    }
                    applied = true;
                    break;
                }
            }
            if (!applied) {
                pendingEdits_[pid.toStdString()] = std::move(edits);
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

bool LuaTuningARADocumentController::doStoreObjectsToStream(juce::ARAOutputStream& output,
                                                         const juce::ARAStoreObjectsFilter*) noexcept {
    try {
        struct PackedSource {
            juce::String pid;
            std::vector<SavedNoteEdit> edits;
        };
        std::vector<PackedSource> packed;

        {
            std::scoped_lock lock(cacheMutex_);
            for (const auto& kv : analysisCache_) {
                PackedSource ps;
                ps.pid = kv.second.persistentId;
                for (const auto& n : kv.second.uiData.notes) {
                    const bool modified = !n.isUnvoiced &&
                                          (std::abs(n.targetMidi - n.originalMidi) > 0.005f ||
                                           std::abs(n.vibratoScale - 1.0f) > 0.01f ||
                                           std::abs(n.formantShiftSt) > 0.04f ||
                                           std::abs(n.gainDb) > 0.08f ||
                                           n.driftFlatten > 0.01f);
                    if (modified) {
                        ps.edits.push_back({ n.startSec, n.targetMidi, n.vibratoScale,
                                             n.formantShiftSt, n.gainDb, n.driftFlatten });
                    }
                }
                if (!ps.edits.empty() && ps.pid.isNotEmpty()) {
                    packed.push_back(std::move(ps));
                }
            }
        }

        output.writeInt(0x4C545531); // "LTU1"
        output.writeInt(2);          // schema v2 (includes per-note vibrato/formant/gain/drift)
        output.writeInt(static_cast<int>(packed.size()));
        for (const auto& ps : packed) {
            output.writeString(ps.pid);
            output.writeInt(static_cast<int>(ps.edits.size()));
            for (const auto& ed : ps.edits) {
                output.writeDouble(ed.startSec);
                output.writeFloat(ed.targetMidi);
                output.writeFloat(ed.vibratoScale);
                output.writeFloat(ed.formantShiftSt);
                output.writeFloat(ed.gainDb);
                output.writeFloat(ed.driftFlatten);
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

juce::ARAPlaybackRenderer* LuaTuningARADocumentController::doCreatePlaybackRenderer() noexcept {
    return new LuaTuningARAPlaybackRenderer(getDocumentController(), this);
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

namespace {

float computeMedian(std::vector<float>& vals) {
    if (vals.empty()) return 0.0f;
    const size_t mid = vals.size() / 2;
    std::nth_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid), vals.end());
    float m = vals[mid];
    if ((vals.size() % 2) == 0 && mid > 0) {
        const auto prevMax = *std::max_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid));
        m = 0.5f * (prevMax + m);
    }
    return m;
}

PitchFrame detectFrameYinEnhanced(std::span<const float> centeredFrame,
                                  double sampleRate,
                                  int frameSize,
                                  float minFreqHz,
                                  float maxFreqHz,
                                  float yinThreshold,
                                  bool hasPrevMidi,
                                  float prevMidi,
                                  double timeSec,
                                  float rms) {
    PitchFrame out;
    out.timeSec = timeSec;
    out.rms = rms;

    const int half = frameSize / 2;
    const int minTau = std::max(2, static_cast<int>(sampleRate / maxFreqHz));
    const int maxTau = std::min(half - 2, static_cast<int>(sampleRate / minFreqHz));
    if (maxTau <= minTau + 2) return out;

    std::vector<float> cmnd(static_cast<size_t>(maxTau + 1), 1.0f);
    float runningSum = 0.0f;
    for (int tau = 1; tau <= maxTau; ++tau) {
        float diff = 0.0f;
        for (int i = 0; i < half; ++i) {
            const float d = centeredFrame[static_cast<size_t>(i)] - centeredFrame[static_cast<size_t>(i + tau)];
            diff += d * d;
        }
        runningSum += diff;
        cmnd[static_cast<size_t>(tau)] = (runningSum > 1e-9f)
                                             ? (diff * static_cast<float>(tau) / runningSum)
                                             : 1.0f;
    }

    float bestScore = 1e9f;
    float bestCmnd = 1.0f;
    float bestMidi = 0.0f;
    bool found = false;

    for (int tau = minTau + 1; tau < maxTau - 1; ++tau) {
        const float val = cmnd[static_cast<size_t>(tau)];
        if (val < 0.36f && val <= cmnd[static_cast<size_t>(tau - 1)] && val <= cmnd[static_cast<size_t>(tau + 1)]) {
            float betterTau = static_cast<float>(tau);
            const float s0 = cmnd[static_cast<size_t>(tau - 1)];
            const float s1 = val;
            const float s2 = cmnd[static_cast<size_t>(tau + 1)];
            const float denom = 2.0f * (s0 - 2.0f * s1 + s2);
            if (std::abs(denom) > 1e-6f) {
                betterTau += (s0 - s2) / denom;
            }
            if (betterTau <= 1.0f) continue;

            const float freq = static_cast<float>(sampleRate) / betterTau;
            const float midi = 69.0f + 12.0f * std::log2(freq / 440.0f);

            float penalty = val;
            if (val >= yinThreshold) penalty += 0.08f;
            if (hasPrevMidi) {
                const float dist = std::abs(midi - prevMidi);
                if (dist > 9.0f && dist < 15.0f) {
                    penalty += 0.14f;
                } else if (dist < 4.0f) {
                    penalty -= 0.04f;
                }
            }

            if (penalty < bestScore) {
                bestScore = penalty;
                bestCmnd = val;
                bestMidi = midi;
                found = true;
            }
        }
    }

    if (!found) return out;
    const float confidence = std::clamp(1.0f - bestCmnd, 0.0f, 1.0f);
    if (confidence < 0.54f || bestMidi < 36.0f || bestMidi > 88.0f) return out;

    out.midiPitch = bestMidi;
    out.confidence = confidence;
    out.voiced = true;
    return out;
}

} // namespace

PitchDetector::PitchDetector(double sampleRate, int frameSize, int hopSize)
    : sampleRate_(sampleRate), frameSize_(frameSize), hopSize_(hopSize) {}

void PitchDetector::prepare(double newSampleRate) { sampleRate_ = newSampleRate; }

PitchFrame PitchDetector::analyzeFrame(std::span<const float> monoFrame, double timeSec) const {
    PitchFrame out;
    out.timeSec = timeSec;
    if (monoFrame.size() < static_cast<size_t>(frameSize_)) return out;

    double energy = 0.0;
    double mean = 0.0;
    int zeroCrossings = 0;
    for (int i = 0; i < frameSize_; ++i) {
        const float s = monoFrame[static_cast<size_t>(i)];
        energy += static_cast<double>(s) * s;
        mean += static_cast<double>(s);
        if (i > 0 && ((s >= 0.0f) != (monoFrame[static_cast<size_t>(i - 1)] >= 0.0f)))
            ++zeroCrossings;
    }

    out.rms = std::sqrt(static_cast<float>(energy / frameSize_));
    if (out.rms < 0.012f || static_cast<float>(zeroCrossings) / static_cast<float>(frameSize_) > 0.21f) {
        return out;
    }

    const float dc = static_cast<float>(mean / frameSize_);
    std::vector<float> centered(static_cast<size_t>(frameSize_));
    for (int i = 0; i < frameSize_; ++i) {
        centered[static_cast<size_t>(i)] = monoFrame[static_cast<size_t>(i)] - dc;
    }

    return detectFrameYinEnhanced(centered, sampleRate_, frameSize_, 72.0f, 1020.0f, 0.14f,
                                  false, 0.0f, timeSec, out.rms);
}

std::vector<VocalNoteEvent> PitchDetector::segmentBuffer(std::span<const float> monoSamples) const {
    std::vector<VocalNoteEvent> notes;
    if (monoSamples.size() < static_cast<size_t>(frameSize_)) return notes;

    const int numFrames = static_cast<int>((monoSamples.size() - static_cast<size_t>(frameSize_)) / static_cast<size_t>(hopSize_));
    if (numFrames <= 4) return notes;

    std::vector<float> rmsList(static_cast<size_t>(numFrames), 0.0f);
    std::vector<float> zcrList(static_cast<size_t>(numFrames), 0.0f);
    float maxRms = 1e-6f;

    for (int f = 0; f < numFrames; ++f) {
        const size_t start = static_cast<size_t>(f * hopSize_);
        double sumSq = 0.0;
        int zc = 0;
        float prev = monoSamples[start];
        for (int i = 0; i < frameSize_; ++i) {
            const float s = monoSamples[start + static_cast<size_t>(i)];
            sumSq += static_cast<double>(s) * s;
            if (i > 0 && ((s >= 0.0f) != (prev >= 0.0f))) ++zc;
            prev = s;
        }
        const float rms = std::sqrt(static_cast<float>(sumSq / frameSize_));
        rmsList[static_cast<size_t>(f)] = rms;
        if (rms > maxRms) maxRms = rms;
        zcrList[static_cast<size_t>(f)] = static_cast<float>(zc) / static_cast<float>(frameSize_);
    }

    const float silenceThreshold = std::max(0.012f, maxRms * 0.075f);

    std::vector<PitchFrame> frames(static_cast<size_t>(numFrames));
    std::vector<float> centered(static_cast<size_t>(frameSize_));
    bool hasPrev = false;
    float prevMidi = 0.0f;
    int unvoicedGap = 0;

    for (int f = 0; f < numFrames; ++f) {
        const size_t start = static_cast<size_t>(f * hopSize_);
        const double timeSec = static_cast<double>(start + static_cast<size_t>(frameSize_ / 2)) / sampleRate_;
        const float rms = rmsList[static_cast<size_t>(f)];
        const float normAmp = std::min(1.0f, rms / maxRms);
        const float zcr = zcrList[static_cast<size_t>(f)];

        if (rms < silenceThreshold || zcr > 0.21f) {
            frames[static_cast<size_t>(f)] = { timeSec, 0.0f, normAmp, 0.0f, false };
            if (++unvoicedGap > 18) hasPrev = false;
            continue;
        }

        double mean = 0.0;
        for (int i = 0; i < frameSize_; ++i) {
            mean += static_cast<double>(monoSamples[start + static_cast<size_t>(i)]);
        }
        const float dc = static_cast<float>(mean / frameSize_);
        for (int i = 0; i < frameSize_; ++i) {
            centered[static_cast<size_t>(i)] = monoSamples[start + static_cast<size_t>(i)] - dc;
        }

        PitchFrame pf = detectFrameYinEnhanced(centered, sampleRate_, frameSize_, 72.0f, 1020.0f, 0.14f,
                                               hasPrev, prevMidi, timeSec, normAmp);
        frames[static_cast<size_t>(f)] = pf;
        if (pf.voiced) {
            hasPrev = true;
            prevMidi = pf.midiPitch;
            unvoicedGap = 0;
        } else if (++unvoicedGap > 18) {
            hasPrev = false;
        }
    }

    std::vector<float> origMidis(static_cast<size_t>(numFrames), 0.0f);
    for (int i = 0; i < numFrames; ++i) origMidis[static_cast<size_t>(i)] = frames[static_cast<size_t>(i)].midiPitch;
    for (int i = 1; i < numFrames - 1; ++i) {
        const auto& a = frames[static_cast<size_t>(i - 1)];
        auto& b = frames[static_cast<size_t>(i)];
        const auto& c = frames[static_cast<size_t>(i + 1)];
        if (a.voiced && b.voiced && c.voiced) {
            std::vector<float> tri = { origMidis[static_cast<size_t>(i - 1)],
                                       origMidis[static_cast<size_t>(i)],
                                       origMidis[static_cast<size_t>(i + 1)] };
            const float m = computeMedian(tri);
            if (std::abs(origMidis[static_cast<size_t>(i)] - m) > 0.65f) {
                b.midiPitch = m;
            } else {
                b.midiPitch = origMidis[static_cast<size_t>(i - 1)] * 0.16f +
                              origMidis[static_cast<size_t>(i)] * 0.68f +
                              origMidis[static_cast<size_t>(i + 1)] * 0.16f;
            }
        } else if (b.voiced && !a.voiced && !c.voiced) {
            b.voiced = false;
            b.midiPitch = 0.0f;
        }
    }

    const double hopSec = static_cast<double>(hopSize_) / sampleRate_;
    int nextId = 1;
    int i = 0;

    while (i < numFrames) {
        if (!frames[static_cast<size_t>(i)].voiced) {
            ++i;
            continue;
        }

        const int segStart = i;
        std::vector<float> seedPitches;
        seedPitches.push_back(frames[static_cast<size_t>(i)].midiPitch);
        float runningMedian = frames[static_cast<size_t>(i)].midiPitch;
        ++i;

        while (i < numFrames) {
            const auto& curr = frames[static_cast<size_t>(i)];
            if (!curr.voiced) {
                if (i + 4 < numFrames &&
                    frames[static_cast<size_t>(i + 2)].voiced &&
                    std::abs(frames[static_cast<size_t>(i + 2)].midiPitch - runningMedian) < 0.85f) {
                    ++i;
                    continue;
                }
                break;
            }

            const int segLen = i - segStart;
            if (segLen > 8 && std::abs(curr.midiPitch - runningMedian) > 0.82f) {
                const bool nextSustained =
                    i + 2 < numFrames &&
                    frames[static_cast<size_t>(i + 1)].voiced &&
                    frames[static_cast<size_t>(i + 2)].voiced &&
                    std::abs(frames[static_cast<size_t>(i + 1)].midiPitch - runningMedian) > 0.72f;
                if (nextSustained) break;
            }

            seedPitches.push_back(curr.midiPitch);
            if (segLen >= 4 && segLen <= 28) {
                const size_t skip = std::min(static_cast<size_t>(4), seedPitches.size() - 1);
                std::vector<float> tail(seedPitches.begin() + static_cast<std::ptrdiff_t>(skip), seedPitches.end());
                runningMedian = computeMedian(tail);
            }
            ++i;
        }

        const int segEnd = i;
        const double dur = static_cast<double>(segEnd - segStart) * hopSec;
        std::vector<PitchFrame> slice;
        std::vector<float> voicedPitches;
        slice.reserve(static_cast<size_t>(segEnd - segStart));

        float sumRms = 0.0f;
        for (int k = segStart; k < segEnd; ++k) {
            const auto& f = frames[static_cast<size_t>(k)];
            slice.push_back(f);
            if (f.voiced) {
                voicedPitches.push_back(f.midiPitch);
                sumRms += f.rms;
            }
        }
        const float meanRms = voicedPitches.empty() ? 0.0f : (sumRms / static_cast<float>(voicedPitches.size()));

        if (dur >= 0.072 && voicedPitches.size() >= 7 && meanRms >= 0.085f) {
            std::sort(voicedPitches.begin(), voicedPitches.end());
            const size_t trim = static_cast<size_t>(static_cast<float>(voicedPitches.size()) * 0.16f);
            const size_t endIdx = std::max(trim + 1, voicedPitches.size() - trim);
            std::vector<float> core(voicedPitches.begin() + static_cast<std::ptrdiff_t>(trim),
                                    voicedPitches.begin() + static_cast<std::ptrdiff_t>(std::min(voicedPitches.size(), endIdx)));
            const float origMidi = computeMedian(core);

            VocalNoteEvent ev;
            ev.id = nextId++;
            ev.startSec = std::max(0.0, slice.front().timeSec - hopSec * 0.4);
            ev.endSec = slice.back().timeSec + hopSec * 0.6;
            ev.originalMidi = origMidi;
            ev.targetMidi = origMidi;
            ev.contour = std::move(slice);
            notes.push_back(std::move(ev));
        }
    }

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
                      float globalFormantShiftSt = 0.0f,
                      float driftSmooth01 = 0.0f,
                      float transitionMs = 65.0f,
                      float vibratoKeep = 1.0f) const;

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

namespace {

float sampleContourMidi(const VocalNoteEvent& n, double tSec) {
    const auto& c = n.contour;
    if (c.empty()) return n.originalMidi;
    if (c.size() == 1) return c.front().voiced ? c.front().midiPitch : n.originalMidi;
    if (tSec <= c.front().timeSec) return c.front().voiced ? c.front().midiPitch : n.originalMidi;
    if (tSec >= c.back().timeSec) return c.back().voiced ? c.back().midiPitch : n.originalMidi;

    // Binary search for bracketing frames
    size_t lo = 0;
    size_t hi = c.size() - 1;
    while (hi - lo > 1) {
        const size_t mid = (lo + hi) / 2;
        if (c[mid].timeSec <= tSec) lo = mid;
        else hi = mid;
    }
    const auto& a = c[lo];
    const auto& b = c[hi];
    if (a.voiced && b.voiced) {
        const double span = std::max(1e-6, b.timeSec - a.timeSec);
        const float frac = static_cast<float>((tSec - a.timeSec) / span);
        return a.midiPitch + (b.midiPitch - a.midiPitch) * frac;
    }
    if (a.voiced) return a.midiPitch;
    if (b.voiced) return b.midiPitch;
    return n.originalMidi;
}

inline float readLinear(const float* data, int len, double pos) {
    if (pos < 0.0 || pos >= static_cast<double>(len - 1)) return 0.0f;
    const int i = static_cast<int>(pos);
    const float frac = static_cast<float>(pos - static_cast<double>(i));
    return data[i] + (data[i + 1] - data[i]) * frac;
}

} // namespace

void PSOLAShifter::prepare(double sampleRate, int /*maxBlockSize*/) {
    sampleRate_ = (sampleRate > 0.0) ? sampleRate : 44100.0;
    grainSamples_ = std::max(512, static_cast<int>(sampleRate_ * 0.044));
}

void PSOLAShifter::reset() {}

void PSOLAShifter::renderRegion(const float* src,
                                float* dst,
                                int numSamples,
                                double regionStartSec,
                                const std::vector<VocalNoteEvent>& notes,
                                bool formantLock,
                                bool bypass,
                                float globalPitchShiftSt,
                                float globalFormantShiftSt,
                                float driftSmooth01,
                                float transitionMs,
                                float vibratoKeep) const {
    if (numSamples <= 0 || src == nullptr || dst == nullptr) return;
    std::memcpy(dst, src, static_cast<size_t>(numSamples) * sizeof(float));
    if (bypass) return;

    constexpr double kTwoPi = 6.28318530717958647692;
    constexpr double kPi = 3.14159265358979323846;

    // Real-time VST3 Insert fallback when no ARA notes are populated yet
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

    const float driftAmt = std::clamp(driftSmooth01, 0.0f, 1.0f);
    const float vibAmt = std::clamp(vibratoKeep, 0.0f, 1.5f);
    const float keepSlow = 1.0f - driftAmt * 0.90f;
    const float transSec = std::clamp(transitionMs, 0.0f, 200.0f) * 0.001f;
    const int transSamples = std::max(0, static_cast<int>(transSec * static_cast<float>(sampleRate_)));

    // ~95ms low-pass splits slow vocal drift from fast vibrato modulation (sample-rate independent)
    const float slowAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(std::max(1.0, sampleRate_ * 0.095)));
    const bool macrosActive = (driftAmt > 0.02f) || (std::abs(vibAmt - 1.0f) > 0.02f);

    double phase = 0.0;
    float lp = 0.0f;
    double prevNoteEndSec = -10.0;
    float prevEndShiftSt = globalPitchShiftSt;

    for (size_t ni = 0; ni < notes.size(); ++ni) {
        const auto& n = notes[ni];
        const int sIdx = std::max(0, static_cast<int>((n.startSec - regionStartSec) * sampleRate_));
        const int eIdx = std::min(numSamples, static_cast<int>((n.endSec - regionStartSec) * sampleRate_));
        if (eIdx <= sIdx + 16) continue;

        if (n.isUnvoiced) {
            const float g = std::pow(10.0f, n.gainDb / 20.0f);
            for (int i = sIdx; i < eIdx; ++i) dst[i] = src[i] * g;
            prevNoteEndSec = -10.0;
            continue;
        }

        const bool touchesPrev = (n.startSec - prevNoteEndSec) < 0.085;
        bool touchesNext = false;
        if (ni + 1 < notes.size() && !notes[ni + 1].isUnvoiced) {
            touchesNext = (notes[ni + 1].startSec - n.endSec) < 0.085;
        }

        const float baseShiftSt = (n.targetMidi - n.originalMidi) + globalPitchShiftSt;
        const float totalFormant = n.formantShiftSt + globalFormantShiftSt;
        const float noteDriftAmt = std::clamp(driftAmt + n.driftFlatten * (1.0f - driftAmt), 0.0f, 1.0f);
        const float noteKeepSlow = 1.0f - noteDriftAmt * 0.90f;
        const float noteVibAmt = std::clamp(vibAmt * n.vibratoScale, 0.0f, 1.5f);
        const bool noteMacrosActive = macrosActive || (noteDriftAmt > 0.02f) || (std::abs(noteVibAmt - 1.0f) > 0.02f);

        const bool noteActive =
            noteMacrosActive ||
            (std::abs(baseShiftSt) >= 0.02f) ||
            (std::abs(totalFormant) >= 0.05f) ||
            (std::abs(n.gainDb) >= 0.1f) ||
            (touchesPrev && transSamples > 8 && std::abs(prevEndShiftSt - baseShiftSt) >= 0.05f);

        if (!noteActive) {
            prevNoteEndSec = n.endSec;
            prevEndShiftSt = baseShiftSt;
            continue;
        }

        if (!touchesPrev) {
            phase = 0.0;
        }

        const float gain = std::pow(10.0f, n.gainDb / 20.0f);
        const int fadeIn = touchesPrev ? std::min((eIdx - sIdx) / 6, static_cast<int>(sampleRate_ * 0.002))
                                       : std::min((eIdx - sIdx) / 4, static_cast<int>(sampleRate_ * 0.010));
        const int fadeOut = touchesNext ? std::min((eIdx - sIdx) / 6, static_cast<int>(sampleRate_ * 0.002))
                                        : std::min((eIdx - sIdx) / 4, static_cast<int>(sampleRate_ * 0.010));
        const int noteLen = eIdx - sIdx;
        const int glideSamples = touchesPrev ? std::min(transSamples, noteLen / 2) : 0;

        float slowDev = 0.0f;
        float lastShiftSt = baseShiftSt;
        const double invSr = 1.0 / sampleRate_;
        const double gLen = static_cast<double>(grainSamples_);

        for (int i = sIdx; i < eIdx; ++i) {
            const int local = i - sIdx;
            float shiftSt = baseShiftSt;

            if (noteMacrosActive && !n.contour.empty()) {
                const double tSec = regionStartSec + static_cast<double>(i) * invSr;
                const float localOrig = sampleContourMidi(n, tSec);
                const float rawDev = std::clamp(localOrig - n.originalMidi, -1.5f, 1.5f);
                slowDev += slowAlpha * (rawDev - slowDev);
                const float vibDev = rawDev - slowDev;
                const float desiredDev = slowDev * noteKeepSlow + vibDev * noteVibAmt;
                shiftSt = (n.targetMidi + desiredDev - localOrig) + globalPitchShiftSt;
            }

            if (glideSamples > 0 && local < glideSamples) {
                const float u = static_cast<float>(local) / static_cast<float>(glideSamples);
                const float w = 0.5f - 0.5f * static_cast<float>(std::cos(kPi * static_cast<double>(u)));
                shiftSt = prevEndShiftSt + (shiftSt - prevEndShiftSt) * w;
            }

            shiftSt = std::clamp(shiftSt, -18.0f, 18.0f);
            lastShiftSt = shiftSt;

            const double ratio = std::pow(2.0, static_cast<double>(shiftSt) / 12.0);
            const double rateDiff = std::abs(ratio - 1.0);
            const float sign = (ratio >= 1.0) ? 1.0f : -1.0f;
            const float tilt = std::clamp(
                (formantLock ? (-shiftSt * 0.015f) : 0.0f) + totalFormant * 0.032f,
                -0.48f, 0.48f);

            phase = std::fmod(phase + rateDiff, gLen);
            const double p1 = phase / gLen;
            const double p2 = std::fmod(p1 + 0.5, 1.0);

            const float w1 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p1));
            const float w2 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p2));

            const float v1 = readLinear(src, numSamples, static_cast<double>(i) + (p1 - 0.5) * gLen * static_cast<double>(sign));
            const float v2 = readLinear(src, numSamples, static_cast<double>(i) + (p2 - 0.5) * gLen * static_cast<double>(sign));
            float shifted = (rateDiff < 0.0015) ? src[i] : (v1 * w1 + v2 * w2);

            const float hp = shifted - lp;
            lp = shifted * 0.7f + lp * 0.3f;
            shifted = (shifted + hp * tilt) * gain;

            float mix = 1.0f;
            if (local < fadeIn) mix = static_cast<float>(local) / static_cast<float>(std::max(1, fadeIn));
            else if (eIdx - i < fadeOut) mix = static_cast<float>(eIdx - i) / static_cast<float>(std::max(1, fadeOut));
            dst[i] = src[i] * (1.0f - mix) + shifted * mix;
        }

        prevNoteEndSec = n.endSec;
        prevEndShiftSt = lastShiftSt;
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
