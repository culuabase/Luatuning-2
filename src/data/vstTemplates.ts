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
#include "PluginProcessor.h"

class LuaTuningAudioProcessorEditor : public juce::AudioProcessorEditor,
                                      public juce::AudioProcessorEditorARAExtension {
public:
    explicit LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p);
    ~LuaTuningAudioProcessorEditor() override = default;

    void paint(juce::Graphics& g) override;
    void resized() override;

private:
    void styleSlider(juce::Slider& slider, const juce::String& suffix);

    LuaTuningAudioProcessor& processor_;

    juce::Slider pitchShiftSlider_;
    juce::Slider formantShiftSlider_;
    juce::Slider correctionSlider_;
    juce::Slider driftSmoothSlider_;
    juce::Slider transitionMsSlider_;
    juce::Slider vibratoKeepSlider_;
    juce::ToggleButton formantLockToggle_ { "Formant Lock" };
    juce::ToggleButton bypassToggle_ { "Bypass Processing" };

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
#include <cmath>

LuaTuningAudioProcessorEditor::LuaTuningAudioProcessorEditor(LuaTuningAudioProcessor& p)
    : AudioProcessorEditor(&p),
      AudioProcessorEditorARAExtension(&p),
      processor_(p) {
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

    setSize(1040, 620);
    setResizable(true, true);
}

void LuaTuningAudioProcessorEditor::styleSlider(juce::Slider& slider, const juce::String& suffix) {
    slider.setSliderStyle(juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle(juce::Slider::TextBoxRight, false, 52, 20);
    slider.setTextValueSuffix(suffix);
    slider.setColour(juce::Slider::backgroundColourId, juce::Colour(0xff1e1e21));
    slider.setColour(juce::Slider::trackColourId, juce::Colour(0xff8b5cf6));
    slider.setColour(juce::Slider::thumbColourId, juce::Colour(0xfff4f4f5));
    slider.setColour(juce::Slider::textBoxTextColourId, juce::Colour(0xfff4f4f5));
    slider.setColour(juce::Slider::textBoxBackgroundColourId, juce::Colour(0xff232326));
    slider.setColour(juce::Slider::textBoxOutlineColourId, juce::Colour(0xff3f3f46));
    addAndMakeVisible(slider);
}

void LuaTuningAudioProcessorEditor::paint(juce::Graphics& g) {
    const int w = getWidth();
    const int h = getHeight();
    const int topBarH = 44;
    const int inspectorW = 264;
    const int keyRailW = 48;
    const int rulerH = 26;
    const int minimapH = 62;
    const int gridW = w - inspectorW - keyRailW;
    const int gridH = h - topBarH - rulerH - minimapH;

    g.fillAll(juce::Colour(0xff28282b));
    g.setColour(juce::Colour(0xff343437));
    g.fillRect(0, 0, w, topBarH);
    g.setColour(juce::Colour(0xff141416));
    g.fillRect(0, topBarH - 1, w, 1);

    g.setColour(juce::Colour(0xfff4f4f5));
    g.setFont(juce::FontOptions(15.0f, juce::Font::bold));
    g.drawText(juce::String(juce::CharPointer_UTF8("L\\xE1\\xBB\\xAD" "aTuning  v")) + luatuning::config::kPluginVersion,
               16, 0, 260, topBarH, juce::Justification::left);

    const bool araBound = processor_.isBoundToARA();
    g.setColour(araBound ? juce::Colour(0xff9b5de5) : juce::Colour(0xfff97316));
    g.setFont(juce::FontOptions(12.0f, juce::Font::bold));
    g.drawText(araBound ? "ARA 2 CONNECTED (ZERO-COPY)" : "VST3 INSERT MODE",
               w - inspectorW - 240, 0, 224, topBarH, juce::Justification::right);

    g.setColour(juce::Colour(0xff2c2c2f));
    g.fillRect(0, topBarH, w - inspectorW, rulerH);
    g.setColour(juce::Colour(0xff71717a));
    g.fillRoundedRectangle(static_cast<float>(keyRailW + 24), static_cast<float>(topBarH + rulerH - 9),
                           static_cast<float>(juce::jmax(80, gridW / 2)), 6.0f, 3.0f);

    g.setColour(juce::Colour(0xff2e2e31));
    g.fillRect(0, topBarH + rulerH, keyRailW, gridH);

    static const char* kNotes[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    const int numRows = 12;
    const float rowH = static_cast<float>(gridH) / static_cast<float>(numRows);
    for (int r = 0; r < numRows; ++r) {
        const int midi = 71 - r;
        const int pc = midi % 12;
        const bool isBlack = (pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10);
        const float y = static_cast<float>(topBarH + rulerH) + r * rowH;

        g.setColour(isBlack ? juce::Colour(0xff2d2d31) : juce::Colour(0xff343438));
        g.fillRect(static_cast<float>(keyRailW), y, static_cast<float>(gridW), rowH);
        g.setColour(juce::Colour(0xff222225));
        g.drawHorizontalLine(static_cast<int>(y), static_cast<float>(keyRailW), static_cast<float>(keyRailW + gridW));

        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(11.0f));
        g.drawText(juce::String(kNotes[pc]) + juce::String(midi / 12 - 1),
                   4, static_cast<int>(y), keyRailW - 8, static_cast<int>(rowH), juce::Justification::centredRight);
    }

    const int numBeats = 8;
    for (int b = 1; b < numBeats; ++b) {
        const float x = static_cast<float>(keyRailW) + static_cast<float>(gridW * b) / static_cast<float>(numBeats);
        g.setColour((b % 4 == 0) ? juce::Colour(0x66000000) : juce::Colour(0x33000000));
        g.drawVerticalLine(static_cast<int>(x), static_cast<float>(topBarH), static_cast<float>(topBarH + rulerH + gridH));
    }

    struct BlobDef { float xFrac, wFrac, row; juce::uint32 colour; };
    const BlobDef blobs[] = {
        { 0.05f, 0.14f, 6.2f, 0xd86b21e8 },
        { 0.21f, 0.11f, 3.0f, 0xd89d17b5 },
        { 0.34f, 0.10f, 4.1f, 0xd8e11d48 },
        { 0.46f, 0.16f, 5.2f, 0xd87c3aed },
        { 0.65f, 0.13f, 8.0f, 0xd84f46e5 },
        { 0.80f, 0.14f, 9.1f, 0xd83b28cc },
    };

    juce::Path pitchLine;
    bool started = false;
    for (const auto& bl : blobs) {
        const float bx = keyRailW + gridW * bl.xFrac;
        const float bw = gridW * bl.wFrac;
        const float by = topBarH + rulerH + bl.row * rowH;
        g.setColour(juce::Colour(bl.colour));
        g.fillRoundedRectangle(bx, by - rowH * 0.42f, bw, rowH * 0.84f, 7.0f);
        g.setColour(juce::Colour(0x55000000));
        g.drawHorizontalLine(static_cast<int>(by), bx + 4.0f, bx + bw - 4.0f);

        for (int s = 0; s <= 12; ++s) {
            const float u = static_cast<float>(s) / 12.0f;
            const float px = bx + bw * u;
            const float py = by + std::sin(u * 14.0f) * (rowH * 0.14f);
            if (!started) { pitchLine.startNewSubPath(px, py); started = true; }
            else pitchLine.lineTo(px, py);
        }
    }
    g.setColour(juce::Colour(0xeef4f4f5));
    g.strokePath(pitchLine, juce::PathStrokeType(1.8f));

    const int mmY = h - minimapH;
    g.setColour(juce::Colour(0xff202023));
    g.fillRect(0, mmY, w - inspectorW, minimapH);
    g.setColour(juce::Colour(0xff111113));
    g.fillRect(0, mmY, w - inspectorW, 1);

    for (const auto& bl : blobs) {
        const float mx = (w - inspectorW) * bl.xFrac;
        const float mw = (w - inspectorW) * bl.wFrac;
        const float my = mmY + 12.0f + (bl.row / 12.0f) * (minimapH - 24.0f);
        g.setColour(juce::Colour(bl.colour));
        g.fillRoundedRectangle(mx, my, mw, 5.0f, 2.5f);
    }
    g.setColour(juce::Colour(0xddffffff));
    g.drawRoundedRectangle(static_cast<float>((w - inspectorW) * 0.18f), static_cast<float>(mmY + 6),
                           static_cast<float>((w - inspectorW) * 0.28f), static_cast<float>(minimapH - 12), 5.0f, 1.5f);

    const int ix = w - inspectorW;
    g.setColour(juce::Colour(0xff303033));
    g.fillRect(ix, topBarH, inspectorW, h - topBarH);
    g.setColour(juce::Colour(0xff121214));
    g.fillRect(ix, topBarH, 1, h - topBarH);

    auto drawHeader = [&](int y, const juce::String& text) {
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
        g.drawText(text, ix + 16, y, inspectorW - 32, 18, juce::Justification::left);
    };
    auto drawInfoRow = [&](int ry, const juce::String& label, const juce::String& val) {
        g.setColour(juce::Colour(0xffa1a1aa));
        g.setFont(juce::FontOptions(11.0f));
        g.drawText(label, ix + 16, ry, 110, 20, juce::Justification::left);
        g.setColour(juce::Colour(0xfff4f4f5));
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
        g.drawText(val, ix + 120, ry, inspectorW - 136, 20, juce::Justification::right);
    };
    auto drawLabel = [&](int y, const juce::String& text) {
        g.setColour(juce::Colour(0xffd4d4d8));
        g.setFont(juce::FontOptions(11.0f));
        g.drawText(text, ix + 16, y, inspectorW - 32, 16, juce::Justification::left);
    };

    drawHeader(topBarH + 14, "SESSION");
    drawInfoRow(topBarH + 34, "Tempo / Scale", juce::String(luatuning::config::kSessionBpm, 0) + " BPM | " + luatuning::config::kDefaultScaleName);

    g.setColour(juce::Colour(0xff1c1c1f));
    g.fillRect(ix + 12, topBarH + 62, inspectorW - 24, 1);

    drawHeader(topBarH + 74, "MAIN VOICE (APVTS)");
    drawLabel(topBarH + 98,  "Pitch Shift");
    drawLabel(topBarH + 144, "Formant Shift");

    g.setColour(juce::Colour(0xff1c1c1f));
    g.fillRect(ix + 12, topBarH + 198, inspectorW - 24, 1);

    drawHeader(topBarH + 210, "TUNING MACROS");
    drawLabel(topBarH + 234, "Correction");
    drawLabel(topBarH + 280, "Drift Smooth");
    drawLabel(topBarH + 326, "Transition");
    drawLabel(topBarH + 372, "Vibrato Keep");

    g.setColour(juce::Colour(0xff71717a));
    g.setFont(juce::FontOptions(10.5f));
    g.drawText(araBound ? "Cubase ARA 2 active" : "Add via Audio -> Extensions",
               ix + 16, h - 28, inspectorW - 32, 18, juce::Justification::left);
}

void LuaTuningAudioProcessorEditor::resized() {
    const int topBarH = 44;
    const int inspectorW = 264;
    const int ix = getWidth() - inspectorW + 14;
    const int sw = inspectorW - 28;
    const int sh = 24;

    pitchShiftSlider_.setBounds(ix, topBarH + 114, sw, sh);
    formantShiftSlider_.setBounds(ix, topBarH + 160, sw, sh);
    correctionSlider_.setBounds(ix, topBarH + 250, sw, sh);
    driftSmoothSlider_.setBounds(ix, topBarH + 296, sw, sh);
    transitionMsSlider_.setBounds(ix, topBarH + 342, sw, sh);
    vibratoKeepSlider_.setBounds(ix, topBarH + 388, sw, sh);
    formantLockToggle_.setBounds(ix, topBarH + 428, sw, 24);
    bypassToggle_.setBounds(ix, topBarH + 458, sw, 24);
}
`;

  const araControllerH = `#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <mutex>
#include <unordered_map>
#include "AudioEngine/PitchDetector.h"

class LuaTuningARADocumentController : public juce::ARADocumentControllerSpecialisation {
public:
    using juce::ARADocumentControllerSpecialisation::ARADocumentControllerSpecialisation;

    bool doRestoreObjectsFromStream(juce::ARAInputStream& input,
                                    const juce::ARARestoreObjectsFilter* filter) noexcept override;
    bool doStoreObjectsToStream(juce::ARAOutputStream& output,
                                const juce::ARAStoreObjectsFilter* filter) noexcept override;

    void analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource);
    const std::vector<luatuning::dsp::VocalNoteEvent>* getNotesForSource(const juce::ARAAudioSource* src) const;

protected:
    juce::ARAPlaybackRenderer* doCreatePlaybackRenderer() noexcept override;

private:
    std::unordered_map<const juce::ARAAudioSource*, std::vector<luatuning::dsp::VocalNoteEvent>> analysisCache_;
    mutable std::mutex cacheMutex_;
};
`;

  const araControllerCpp = `#include "ARADocumentController.h"
#include <juce_audio_formats/juce_audio_formats.h>

void LuaTuningARADocumentController::analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource) {
    if (audioSource == nullptr) return;
    {
        std::scoped_lock lock(cacheMutex_);
        if (analysisCache_.find(audioSource) != analysisCache_.end()) return;
    }

    const auto numSamples = static_cast<int>(audioSource->getSampleCount());
    if (numSamples <= 2048) return;

    juce::ARAAudioSourceReader reader(audioSource);
    if (!reader.isValid()) return;
    juce::AudioBuffer<float> mono(1, numSamples);
    reader.read(&mono, 0, numSamples, 0, true, false);

    luatuning::dsp::PitchDetector detector(audioSource->getSampleRate());
    auto notes = detector.segmentBuffer({ mono.getReadPointer(0), static_cast<size_t>(numSamples) });

    std::scoped_lock lock(cacheMutex_);
    analysisCache_[audioSource] = std::move(notes);
}

const std::vector<luatuning::dsp::VocalNoteEvent>*
LuaTuningARADocumentController::getNotesForSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    return (it != analysisCache_.end()) ? &it->second : nullptr;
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
