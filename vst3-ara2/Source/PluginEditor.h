#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <memory>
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

    juce::Font getTextButtonFont(juce::TextButton&, int buttonHeight) override;
    juce::Label* createSliderTextBox(juce::Slider& slider) override;
};

class VoxeraAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   public juce::AudioProcessorEditorARAExtension,
                                   private juce::Timer {
public:
    explicit VoxeraAudioProcessorEditor(VoxeraAudioProcessor& p);
    ~VoxeraAudioProcessorEditor() override;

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
    void scheduleReRender();
    void triggerReRenderNow();

    VoxeraARADocumentController* getSpecialisedController() const noexcept;
    juce::ARAAudioSource* getActiveAudioSource() const noexcept;

    struct LayoutMetrics {
        int topBarH = 38;
        int rulerH = 26;
        int keyRailW = 48;
        int inspectorW = 248;
        int minimapH = 54;
        int gridX = 48;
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

    VoxeraAudioProcessor& processor_;
    VoviousLookAndFeel lnf_;

    // Real cached ARA data for smooth 60fps painting
    AnalyzedSourceData cachedData_;
    const juce::ARAAudioSource* activeSourcePtr_ = nullptr;
    bool araSampleAccessOk_ = false;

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

    // View & navigation state
    bool showBlobs_ = true;
    bool showCurve_ = true;
    bool showLabels_ = true;
    bool isFitAll_ = false;
    double viewStartSec_ = 0.0;
    double viewSpanSec_ = 5.0;
    float minMidi_ = 52.0f;
    float maxMidi_ = 68.0f;

    // Note editing drag state
    int selectedNoteId_ = -1;
    int draggingNoteId_ = -1;
    float dragStartY_ = 0.0f;
    float dragStartTargetMidi_ = 60.0f;
    bool draggingMinimap_ = false;

    // Top toolbar buttons
    juce::TextButton autoBtn_   { "Auto" };
    juce::TextButton resetBtn_  { "Reset" };
    juce::TextButton blobsBtn_  { "Blobs" };
    juce::TextButton curveBtn_  { "Curve" };
    juce::TextButton labelsBtn_ { "Labels" };
    juce::TextButton fitBtn_    { "Fit" };

    // Right inspector APVTS controls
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

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(VoxeraAudioProcessorEditor)
};
