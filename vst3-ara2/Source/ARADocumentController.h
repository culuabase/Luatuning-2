#pragma once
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
    std::vector<voxera::dsp::VocalNoteEvent> notes;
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

class VoxeraARADocumentController;

class VoxeraARAPlaybackRenderer : public juce::ARAPlaybackRenderer {
public:
    VoxeraARAPlaybackRenderer(ARA::PlugIn::DocumentController* documentController,
                              VoxeraARADocumentController* ownerController);
    ~VoxeraARAPlaybackRenderer() override = default;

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
    VoxeraARADocumentController* owner_ = nullptr;
    double currentSampleRate_ = 44100.0;
    std::atomic<bool> bypass_ { false };
    std::atomic<double> livePlayheadSec_ { 0.0 };
    std::atomic<bool> liveIsPlaying_ { false };
};

class VoxeraARADocumentController : public juce::ARADocumentControllerSpecialisation {
public:
    using juce::ARADocumentControllerSpecialisation::ARADocumentControllerSpecialisation;

    bool doRestoreObjectsFromStream(juce::ARAInputStream& input,
                                    const juce::ARARestoreObjectsFilter* filter) noexcept override;
    bool doStoreObjectsToStream(juce::ARAOutputStream& output,
                                const juce::ARAStoreObjectsFilter* filter) noexcept override;

    void analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource);
    const std::vector<voxera::dsp::VocalNoteEvent>* getNotesForSource(const juce::ARAAudioSource* src) const;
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
                      const std::vector<voxera::dsp::VocalNoteEvent>& notes);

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
