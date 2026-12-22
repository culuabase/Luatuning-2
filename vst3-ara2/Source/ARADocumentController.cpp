#include "ARADocumentController.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <cmath>

void VoxeraARADocumentController::analyzeAudioSourceIfNeeded(juce::ARAAudioSource* audioSource) {
    if (audioSource == nullptr) return;
    if (!audioSource->isSampleAccessEnabled()) return;
    {
        std::scoped_lock lock(cacheMutex_);
        if (analysisCache_.find(audioSource) != analysisCache_.end()) return;
    }

    const double sr = audioSource->getSampleRate();
    const juce::int64 totalSamples = static_cast<juce::int64>(audioSource->getSampleCount());
    if (sr <= 0.0 || totalSamples <= 2048) return;

    // Safely cap analysis buffer at 45 seconds so large Cubase clips analyze rapidly
    const juce::int64 maxSamples = static_cast<juce::int64>(sr * 45.0);
    const int numSamples = static_cast<int>(std::min(totalSamples, maxSamples));

    juce::ARAAudioSourceReader reader(audioSource);
    if (!reader.isValid()) return;

    juce::AudioBuffer<float> mono(1, numSamples);
    mono.clear();
    if (!reader.read(&mono, 0, numSamples, 0, true, false)) return;

    const float* data = mono.getReadPointer(0);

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
    voxera::dsp::PitchDetector detector(sr, 1536, 256);
    auto notes = detector.segmentBuffer({ data, static_cast<size_t>(numSamples) });

    AnalyzedSourceData out;
    out.notes = std::move(notes);
    out.waveformPeaks = std::move(peaks);
    out.durationSec = static_cast<double>(numSamples) / sr;
    out.sampleRate = sr;

    std::scoped_lock lock(cacheMutex_);
    analysisCache_[audioSource] = std::move(out);
}

const std::vector<voxera::dsp::VocalNoteEvent>*
VoxeraARADocumentController::getNotesForSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    return (it != analysisCache_.end()) ? &it->second.notes : nullptr;
}

AnalyzedSourceData VoxeraARADocumentController::copyAnalyzedSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return {};
    return it->second;
}

void VoxeraARADocumentController::setNoteTargetMidi(const juce::ARAAudioSource* src, int noteId, float targetMidi) {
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

void VoxeraARADocumentController::applyAutoCorrection(const juce::ARAAudioSource* src, float correctionAmount01) {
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

void VoxeraARADocumentController::resetNotes(const juce::ARAAudioSource* src) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.notes) {
        n.targetMidi = n.originalMidi;
    }
}

bool VoxeraARADocumentController::doRestoreObjectsFromStream(juce::ARAInputStream&,
                                                             const juce::ARARestoreObjectsFilter*) noexcept {
    return true;
}

bool VoxeraARADocumentController::doStoreObjectsToStream(juce::ARAOutputStream&,
                                                         const juce::ARAStoreObjectsFilter*) noexcept {
    return true;
}

juce::ARAPlaybackRenderer* VoxeraARADocumentController::doCreatePlaybackRenderer() noexcept {
    return new juce::ARAPlaybackRenderer(getDocumentController());
}

const ARA::ARAFactory* JUCE_CALLTYPE createARAFactory() {
    return juce::ARADocumentControllerSpecialisation::createARAFactory<VoxeraARADocumentController>();
}
