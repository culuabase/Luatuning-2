#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <atomic>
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

struct RenderSnapshot {
    std::shared_ptr<const std::vector<float>> drySamples;
    std::shared_ptr<const std::vector<float>> tunedSamples;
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
    void applyAutoCorrection(const juce::ARAAudioSource* src, float correctionAmount01);
    void resetNotes(const juce::ARAAudioSource* src);

    // Offline message-thread re-render producing lock-free-safe audio snapshot for Cubase playback
    void reRenderSource(const juce::ARAAudioSource* src,
                        float globalPitchShiftSt,
                        float globalFormantShiftSt,
                        bool formantLock,
                        float driftSmooth01 = 0.0f,
                        float transitionMs = 65.0f,
                        float vibratoKeep = 1.0f);

    // Lightweight snapshot fetch for real-time audio thread (never allocates or blocks long)
    bool tryCopyRenderSnapshot(const juce::ARAAudioSource* src,
                               const float*& outDryPtr,
                               const float*& outTunedPtr,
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
