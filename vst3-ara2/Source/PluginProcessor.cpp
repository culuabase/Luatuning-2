#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "ARADocumentController.h"
#include "AudioEngine/VocalPresetConfig.h"

VoxeraAudioProcessor::VoxeraAudioProcessor()
    : AudioProcessor(BusesProperties()
        .withInput("Input", juce::AudioChannelSet::stereo(), true)
        .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts_(*this, nullptr, "PARAMETERS", createParameterLayout()) {}

juce::AudioProcessorValueTreeState::ParameterLayout VoxeraAudioProcessor::createParameterLayout() {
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
        voxera::config::kDefaultCorrectionAmt * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "drift_smooth", 1 }, "Drift Smooth",
        juce::NormalisableRange<float>(0.0f, 100.0f, 1.0f),
        voxera::config::kDefaultDriftSmooth * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "transition_ms", 1 }, "Transition Ms",
        juce::NormalisableRange<float>(0.0f, 200.0f, 1.0f),
        voxera::config::kDefaultTransitionMs));
    params.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID { "vibrato_keep", 1 }, "Vibrato Keep",
        juce::NormalisableRange<float>(0.0f, 150.0f, 1.0f),
        voxera::config::kDefaultVibratoKeep * 100.0f));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "formant_lock", 1 }, "Formant Lock",
        voxera::config::kDefaultFormantLock));
    params.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID { "bypass", 1 }, "Bypass", false));
    params.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID { "key_root", 1 }, "Key Root",
        juce::StringArray { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" },
        voxera::config::kDefaultKeyRoot));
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

void VoxeraAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    shifter_.prepare(sampleRate, samplesPerBlock);
    if (isBoundToARA()) {
        prepareToPlayForARA(sampleRate, samplesPerBlock, getMainBusNumOutputChannels(), getProcessingPrecision());
    }
}

void VoxeraAudioProcessor::releaseResources() {
    shifter_.reset();
    if (isBoundToARA()) {
        releaseResourcesForARA();
    }
}

void VoxeraAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) {
    juce::ScopedNoDenormals noDenormals;

    if (isBoundToARA()) {
        const bool bypass = apvts_.getRawParameterValue("bypass")->load() > 0.5f;
        if (auto* renderer = getPlaybackRenderer<VoxeraARAPlaybackRenderer>()) {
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

juce::AudioProcessorEditor* VoxeraAudioProcessor::createEditor() {
    return new VoxeraAudioProcessorEditor(*this);
}

void VoxeraAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts_.copyState();
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    if (xml != nullptr) {
        copyXmlToBinary(*xml, destData);
    }
}

void VoxeraAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName(apvts_.state.getType())) {
        apvts_.replaceState(juce::ValueTree::fromXml(*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new VoxeraAudioProcessor();
}
