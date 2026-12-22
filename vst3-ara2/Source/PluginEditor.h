#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "PluginProcessor.h"

#include <memory>

class VoxeraAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   public juce::AudioProcessorEditorARAExtension {
public:
    explicit VoxeraAudioProcessorEditor(VoxeraAudioProcessor& p);
    ~VoxeraAudioProcessorEditor() override = default;

    void paint(juce::Graphics& g) override;
    void resized() override;

private:
    void styleSlider(juce::Slider& slider, const juce::String& suffix);

    VoxeraAudioProcessor& processor_;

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

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(VoxeraAudioProcessorEditor)
};
