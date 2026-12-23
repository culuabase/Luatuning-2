#pragma once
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

class VoxeraAudioProcessorEditor : public juce::AudioProcessorEditor,
                                   public juce::AudioProcessorEditorARAExtension,
                                   private juce::Timer {
public:
    explicit VoxeraAudioProcessorEditor(VoxeraAudioProcessor& p);
    ~VoxeraAudioProcessorEditor() override;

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

    VoxeraARADocumentController* getSpecialisedController() const noexcept;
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

    VoxeraAudioProcessor& processor_;
    VoviousLookAndFeel lnf_;

    // Real cached ARA data for smooth 60fps painting
    AnalyzedSourceData cachedData_;
    const juce::ARAAudioSource* activeSourcePtr_ = nullptr;
    bool araSampleAccessOk_ = false;

    // Undo / Redo note stacks (bounded to 40 steps)
    std::deque<std::vector<voxera::dsp::VocalNoteEvent>> undoStack_;
    std::deque<std::vector<voxera::dsp::VocalNoteEvent>> redoStack_;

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
        std::vector<voxera::dsp::VocalNoteEvent> notes;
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

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(VoxeraAudioProcessorEditor)
};
