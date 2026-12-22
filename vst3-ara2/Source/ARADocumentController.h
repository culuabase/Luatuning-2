#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <mutex>
#include <unordered_map>
#include <vector>
#include "AudioEngine/PitchDetector.h"

struct AnalyzedSourceData {
    std::vector<voxera::dsp::VocalNoteEvent> notes;
    std::vector<float> waveformPeaks;
    double durationSec = 0.0;
    double sampleRate = 44100.0;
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

protected:
    juce::ARAPlaybackRenderer* doCreatePlaybackRenderer() noexcept override;

private:
    std::unordered_map<const juce::ARAAudioSource*, AnalyzedSourceData> analysisCache_;
    mutable std::mutex cacheMutex_;
};
