#include "ARADocumentController.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <cmath>

// ============================================================================
// VoxeraARAPlaybackRenderer — Real-time tuned vocal playback in Cubase ARA 2
// ============================================================================
VoxeraARAPlaybackRenderer::VoxeraARAPlaybackRenderer(ARA::PlugIn::DocumentController* documentController,
                                                     VoxeraARADocumentController* ownerController)
    : juce::ARAPlaybackRenderer(documentController),
      owner_(ownerController) {}

void VoxeraARAPlaybackRenderer::prepareToPlay(double sampleRate,
                                              int /*maximumSamplesPerBlock*/,
                                              int /*numChannels*/,
                                              juce::AudioProcessor::ProcessingPrecision /*precision*/,
                                              AlwaysNonRealtime /*alwaysNonRealtime*/) {
    currentSampleRate_ = (sampleRate > 0.0) ? sampleRate : 44100.0;
}

void VoxeraARAPlaybackRenderer::releaseResources() {
    liveIsPlaying_.store(false, std::memory_order_relaxed);
}

bool VoxeraARAPlaybackRenderer::processBlock(juce::AudioBuffer<float>& buffer,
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
        const float* tunedPtr = nullptr;
        int cachedLen = 0;
        double srcRate = currentSampleRate_;
        const bool hasSnap = owner_->tryCopyRenderSnapshot(src, dryPtr, tunedPtr, cachedLen, srcRate, bypass);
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

        const float* readPtr = (bypass || tunedPtr == nullptr) ? dryPtr : tunedPtr;
        if (readPtr == nullptr) continue;

        const double rateRatio = srcRate / currentSampleRate_;

        for (int i = 0; i < numSamples; ++i) {
            const double tHost = blockStartSec + static_cast<double>(i) / currentSampleRate_;
            if (tHost < regStartPlayback || tHost >= regEndPlayback) continue;

            const double tMod = modOffsetSec + (tHost - regStartPlayback);
            const double srcPos = tMod * srcRate;
            if (srcPos < 0.0 || srcPos >= static_cast<double>(cachedLen - 1)) continue;

            const int idx = static_cast<int>(srcPos);
            const float frac = static_cast<float>(srcPos - static_cast<double>(idx));
            const float s = (std::abs(rateRatio - 1.0) < 1e-5)
                                ? readPtr[idx]
                                : (readPtr[idx] + (readPtr[idx + 1] - readPtr[idx]) * frac);

            for (int ch = 0; ch < numChannels; ++ch) {
                buffer.addSample(ch, i, s);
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
// VoxeraARADocumentController
// ============================================================================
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
    voxera::dsp::PitchDetector detector(sr, 1536, 256);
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
    snap.sampleRate = sr;
    snap.numSamples = numSamples;
    {
        const juce::SpinLock::ScopedLockType sl(snapshotLock_);
        renderSnapshots_[audioSource] = std::move(snap);
    }
}

const std::vector<voxera::dsp::VocalNoteEvent>*
VoxeraARADocumentController::getNotesForSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    return (it != analysisCache_.end()) ? &it->second.uiData.notes : nullptr;
}

AnalyzedSourceData VoxeraARADocumentController::copyAnalyzedSource(const juce::ARAAudioSource* src) const {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return {};
    return it->second.uiData;
}

void VoxeraARADocumentController::setNoteTargetMidi(const juce::ARAAudioSource* src, int noteId, float targetMidi) {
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

void VoxeraARADocumentController::applyAutoCorrection(const juce::ARAAudioSource* src,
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

void VoxeraARADocumentController::resetNotes(const juce::ARAAudioSource* src) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        n.targetMidi = n.originalMidi;
    }
}

void VoxeraARADocumentController::replaceNotes(const juce::ARAAudioSource* src,
                                               const std::vector<voxera::dsp::VocalNoteEvent>& notes) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    it->second.uiData.notes = notes;
}

void VoxeraARADocumentController::reRenderSource(const juce::ARAAudioSource* src,
                                                 float globalPitchShiftSt,
                                                 float globalFormantShiftSt,
                                                 bool formantLock,
                                                 float driftSmooth01,
                                                 float transitionMs,
                                                 float vibratoKeep) {
    if (src == nullptr) return;
    std::shared_ptr<const std::vector<float>> dry;
    std::vector<voxera::dsp::VocalNoteEvent> notesCopy;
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
    auto rendered = std::make_shared<std::vector<float>>(static_cast<size_t>(nSamples), 0.0f);

    voxera::dsp::PSOLAShifter shifter;
    shifter.prepare(sr, 512);
    shifter.renderRegion(dry->data(),
                         rendered->data(),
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

    std::shared_ptr<const std::vector<float>> oldTuned;
    {
        const juce::SpinLock::ScopedLockType sl(snapshotLock_);
        auto& snap = renderSnapshots_[src];
        oldTuned = snap.tunedSamples;
        snap.drySamples = dry;
        snap.tunedSamples = rendered;
        snap.sampleRate = sr;
        snap.numSamples = nSamples;
    }

    if (oldTuned && oldTuned != dry) {
        std::scoped_lock rlock(retiredMutex_);
        retiredBuffers_.push_back(std::move(oldTuned));
    }
}

bool VoxeraARADocumentController::tryCopyRenderSnapshot(const juce::ARAAudioSource* src,
                                                        const float*& outDryPtr,
                                                        const float*& outTunedPtr,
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
    outTunedPtr = bypass ? outDryPtr : (snap.tunedSamples ? snap.tunedSamples->data() : outDryPtr);
    outNumSamples = snap.numSamples;
    outSampleRate = snap.sampleRate;
    return true;
}

void VoxeraARADocumentController::collectGarbageSnapshots() {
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

bool VoxeraARADocumentController::doRestoreObjectsFromStream(juce::ARAInputStream& input,
                                                             const juce::ARARestoreObjectsFilter*) noexcept {
    try {
        if (input.isExhausted()) return true;
        const juce::int32 magic = input.readInt();
        if (magic != 0x4C545531) return true; // "LTU1"
        const juce::int32 version = input.readInt();
        if (version != 1) return true;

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

bool VoxeraARADocumentController::doStoreObjectsToStream(juce::ARAOutputStream& output,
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
                    if (!n.isUnvoiced && std::abs(n.targetMidi - n.originalMidi) > 0.005f) {
                        ps.edits.push_back({ n.startSec, n.targetMidi });
                    }
                }
                if (!ps.edits.empty() && ps.pid.isNotEmpty()) {
                    packed.push_back(std::move(ps));
                }
            }
        }

        output.writeInt(0x4C545531); // "LTU1"
        output.writeInt(1);          // schema v1
        output.writeInt(static_cast<int>(packed.size()));
        for (const auto& ps : packed) {
            output.writeString(ps.pid);
            output.writeInt(static_cast<int>(ps.edits.size()));
            for (const auto& ed : ps.edits) {
                output.writeDouble(ed.startSec);
                output.writeFloat(ed.targetMidi);
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

juce::ARAPlaybackRenderer* VoxeraARADocumentController::doCreatePlaybackRenderer() noexcept {
    return new VoxeraARAPlaybackRenderer(getDocumentController(), this);
}

const ARA::ARAFactory* JUCE_CALLTYPE createARAFactory() {
    return juce::ARADocumentControllerSpecialisation::createARAFactory<VoxeraARADocumentController>();
}
