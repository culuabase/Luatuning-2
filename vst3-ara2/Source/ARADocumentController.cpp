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
        const float* tunedLPtr = nullptr;
        const float* tunedRPtr = nullptr;
        int cachedLen = 0;
        double srcRate = currentSampleRate_;
        const bool hasSnap = owner_->tryCopyRenderSnapshot(src, dryPtr, tunedLPtr, tunedRPtr, cachedLen, srcRate, bypass);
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

        const float* readLPtr = (bypass || tunedLPtr == nullptr) ? dryPtr : tunedLPtr;
        const float* readRPtr = (bypass || tunedRPtr == nullptr) ? readLPtr : tunedRPtr;
        if (readLPtr == nullptr) continue;

        const double rateRatio = srcRate / currentSampleRate_;

        for (int i = 0; i < numSamples; ++i) {
            const double tHost = blockStartSec + static_cast<double>(i) / currentSampleRate_;
            if (tHost < regStartPlayback || tHost >= regEndPlayback) continue;

            const double tMod = modOffsetSec + (tHost - regStartPlayback);
            const double srcPos = tMod * srcRate;
            if (srcPos < 0.0 || srcPos >= static_cast<double>(cachedLen - 1)) continue;

            const int idx = static_cast<int>(srcPos);
            const float frac = static_cast<float>(srcPos - static_cast<double>(idx));
            const bool exactRate = (std::abs(rateRatio - 1.0) < 1e-5);
            const float sL = exactRate
                                 ? readLPtr[idx]
                                 : (readLPtr[idx] + (readLPtr[idx + 1] - readLPtr[idx]) * frac);
            const float sR = (readRPtr == readLPtr)
                                 ? sL
                                 : (exactRate
                                        ? readRPtr[idx]
                                        : (readRPtr[idx] + (readRPtr[idx + 1] - readRPtr[idx]) * frac));

            if (numChannels >= 2) {
                buffer.addSample(0, i, sL);
                buffer.addSample(1, i, sR);
                for (int ch = 2; ch < numChannels; ++ch) {
                    buffer.addSample(ch, i, 0.5f * (sL + sR));
                }
            } else {
                buffer.addSample(0, i, 0.5f * (sL + sR));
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
                        n.vibratoScale = std::clamp(saved.vibratoScale, 0.0f, 1.5f);
                        n.formantShiftSt = std::clamp(saved.formantShiftSt, -6.0f, 6.0f);
                        n.gainDb = std::clamp(saved.gainDb, -12.0f, 12.0f);
                        n.driftFlatten = std::clamp(saved.driftFlatten, 0.0f, 1.0f);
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
    snap.tunedRightSamples = dryVec;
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

void VoxeraARADocumentController::setNoteOverrides(const juce::ARAAudioSource* src,
                                                   int noteId,
                                                   float vibratoScale,
                                                   float formantShiftSt,
                                                   float gainDb,
                                                   float driftFlatten) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    for (auto& n : it->second.uiData.notes) {
        if (n.id == noteId) {
            n.vibratoScale = std::clamp(vibratoScale, 0.0f, 1.5f);
            n.formantShiftSt = std::clamp(formantShiftSt, -6.0f, 6.0f);
            n.gainDb = std::clamp(gainDb, -12.0f, 12.0f);
            n.driftFlatten = std::clamp(driftFlatten, 0.0f, 1.0f);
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
        n.vibratoScale = 1.0f;
        n.formantShiftSt = 0.0f;
        n.gainDb = 0.0f;
        n.driftFlatten = 0.0f;
    }
}

void VoxeraARADocumentController::replaceNotes(const juce::ARAAudioSource* src,
                                               const std::vector<voxera::dsp::VocalNoteEvent>& notes) {
    std::scoped_lock lock(cacheMutex_);
    auto it = analysisCache_.find(src);
    if (it == analysisCache_.end()) return;
    it->second.uiData.notes = notes;
}

bool VoxeraARADocumentController::detectKeyAndScale(const juce::ARAAudioSource* src,
                                                    int& outKeyRoot,
                                                    int& outScaleMode) const {
    std::vector<voxera::dsp::VocalNoteEvent> notesCopy;
    {
        std::scoped_lock lock(cacheMutex_);
        auto it = analysisCache_.find(src);
        if (it == analysisCache_.end() || it->second.uiData.notes.empty()) return false;
        notesCopy = it->second.uiData.notes;
    }

    double hist[12] = {};
    double totalWeight = 0.0;
    for (const auto& n : notesCopy) {
        if (n.isUnvoiced) continue;
        const double dur = std::max(0.02, n.endSec - n.startSec);
        const int pc = ((static_cast<int>(std::round(n.originalMidi)) % 12) + 12) % 12;
        hist[pc] += dur;
        totalWeight += dur;
    }
    if (totalWeight < 0.25) return false;

    // Krumhansl-Schmuckler tonal hierarchy weights
    static constexpr double kMajorProf[12] = { 6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88 };
    static constexpr double kMinorProf[12] = { 6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17 };

    auto pearson = [&](const double* prof, int root) {
        double meanH = 0.0, meanP = 0.0;
        for (int i = 0; i < 12; ++i) {
            meanH += hist[i];
            meanP += prof[i];
        }
        meanH /= 12.0;
        meanP /= 12.0;
        double num = 0.0, denH = 0.0, denP = 0.0;
        for (int i = 0; i < 12; ++i) {
            const double dh = hist[(i + root) % 12] - meanH;
            const double dp = prof[i] - meanP;
            num += dh * dp;
            denH += dh * dh;
            denP += dp * dp;
        }
        const double den = std::sqrt(denH * denP);
        return (den > 1e-9) ? (num / den) : -1.0;
    };

    double bestScore = -2.0;
    int bestRoot = 0;
    int bestMode = 1;
    for (int root = 0; root < 12; ++root) {
        const double sMaj = pearson(kMajorProf, root);
        if (sMaj > bestScore) { bestScore = sMaj; bestRoot = root; bestMode = 1; }
        const double sMin = pearson(kMinorProf, root);
        if (sMin > bestScore) { bestScore = sMin; bestRoot = root; bestMode = 2; }
    }
    outKeyRoot = bestRoot;
    outScaleMode = bestMode;
    return true;
}

void VoxeraARADocumentController::reRenderSource(const juce::ARAAudioSource* src,
                                                 float globalPitchShiftSt,
                                                 float globalFormantShiftSt,
                                                 bool formantLock,
                                                 float driftSmooth01,
                                                 float transitionMs,
                                                 float vibratoKeep,
                                                 const HarmonySettings& harmony) {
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
    auto renderedL = std::make_shared<std::vector<float>>(static_cast<size_t>(nSamples), 0.0f);
    std::shared_ptr<std::vector<float>> renderedR = renderedL;

    voxera::dsp::PSOLAShifter shifter;
    shifter.prepare(sr, 512);
    shifter.renderRegion(dry->data(),
                         renderedL->data(),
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

    // Optional Stereo Harmony & Haas Vocal Doubler rendering (zero extra cost when disabled)
    if (harmony.anyActive()) {
        renderedR = std::make_shared<std::vector<float>>(*renderedL);
        const float mix = std::clamp(harmony.mix01, 0.0f, 1.0f);
        const float spread = std::clamp(harmony.spread01, 0.0f, 1.0f);
        std::vector<float> voiceBuf(static_cast<size_t>(nSamples), 0.0f);

        auto addPannedVoice = [&](const std::vector<float>& buf, float gain, float pan, int delaySamples, float lpAlpha) {
            const float p = std::clamp(pan, -1.0f, 1.0f);
            const float gL = gain * std::sqrt(0.5f * (1.0f - p));
            const float gR = gain * std::sqrt(0.5f * (1.0f + p));
            float lpState = 0.0f;
            for (int i = 0; i < nSamples; ++i) {
                const int srcIdx = i - delaySamples;
                const float raw = (srcIdx >= 0 && srcIdx < nSamples) ? buf[static_cast<size_t>(srcIdx)] : 0.0f;
                lpState += lpAlpha * (raw - lpState);
                (*renderedL)[static_cast<size_t>(i)] += lpState * gL;
                (*renderedR)[static_cast<size_t>(i)] += lpState * gR;
            }
        };

        auto renderHarmonyVoice = [&](int degStep, float fixedSemi, float voiceGain, float pan, int delayMs, float lpAlpha) {
            auto hNotes = notesCopy;
            for (auto& n : hNotes) {
                if (n.isUnvoiced) continue;
                n.targetMidi = (degStep != 0)
                                   ? diatonicShiftMidi(n.targetMidi, degStep, harmony.keyRoot, harmony.scaleMode)
                                   : std::clamp(n.targetMidi + fixedSemi, 36.0f, 92.0f);
            }
            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(),
                                 voiceBuf.data(),
                                 nSamples,
                                 0.0,
                                 hNotes,
                                 true,
                                 false,
                                 globalPitchShiftSt,
                                 globalFormantShiftSt + harmony.formantSt,
                                 std::min(1.0f, driftSmooth01 + 0.15f),
                                 transitionMs,
                                 vibratoKeep * 0.85f);
            const int delaySamp = static_cast<int>(sr * (static_cast<double>(delayMs) * 0.001));
            addPannedVoice(voiceBuf, voiceGain, pan, delaySamp, lpAlpha);
        };

        if (harmony.doubler) {
            const float haasMs = 9.0f + spread * 12.0f;
            const int haasL = static_cast<int>(sr * (static_cast<double>(haasMs) * 0.001));
            const int haasR = static_cast<int>(sr * (static_cast<double>(haasMs + 4.5f) * 0.001));
            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(), voiceBuf.data(), nSamples, 0.0, notesCopy, true, false,
                                 globalPitchShiftSt + 0.09f, globalFormantShiftSt + 0.25f,
                                 driftSmooth01, transitionMs, vibratoKeep * 0.9f);
            addPannedVoice(voiceBuf, mix * 0.56f, -spread * 0.88f, haasL, 0.52f);

            std::fill(voiceBuf.begin(), voiceBuf.end(), 0.0f);
            shifter.reset();
            shifter.renderRegion(dry->data(), voiceBuf.data(), nSamples, 0.0, notesCopy, true, false,
                                 globalPitchShiftSt - 0.09f, globalFormantShiftSt - 0.25f,
                                 driftSmooth01, transitionMs, vibratoKeep * 0.9f);
            addPannedVoice(voiceBuf, mix * 0.56f, +spread * 0.88f, haasR, 0.52f);
        }
        if (harmony.third) {
            renderHarmonyVoice(2, 0.0f, mix * 0.62f, -spread * 0.55f, 14, 0.58f);
        }
        if (harmony.fifth) {
            renderHarmonyVoice(4, 0.0f, mix * 0.52f, +spread * 0.55f, 18, 0.55f);
        }
        if (harmony.octave) {
            renderHarmonyVoice(0, -12.0f, mix * 0.48f, 0.0f, 8, 0.44f);
        }

        // Gentle soft-clip limiter to prevent stereo bus clipping when all layers are stacked
        auto softLimit = [](std::vector<float>& buf) {
            for (float& s : buf) {
                const float a = std::abs(s);
                if (a > 0.92f) {
                    const float sign = (s >= 0.0f) ? 1.0f : -1.0f;
                    s = sign * (0.92f + 0.08f * std::tanh((a - 0.92f) * 8.0f));
                }
            }
        };
        softLimit(*renderedL);
        softLimit(*renderedR);
    }

    std::shared_ptr<const std::vector<float>> oldL, oldR;
    {
        const juce::SpinLock::ScopedLockType sl(snapshotLock_);
        auto& snap = renderSnapshots_[src];
        oldL = snap.tunedSamples;
        oldR = snap.tunedRightSamples;
        snap.drySamples = dry;
        snap.tunedSamples = renderedL;
        snap.tunedRightSamples = renderedR;
        snap.sampleRate = sr;
        snap.numSamples = nSamples;
    }

    {
        std::scoped_lock rlock(retiredMutex_);
        if (oldL && oldL != dry) retiredBuffers_.push_back(std::move(oldL));
        if (oldR && oldR != dry && oldR != oldL) retiredBuffers_.push_back(std::move(oldR));
    }
}

bool VoxeraARADocumentController::tryCopyRenderSnapshot(const juce::ARAAudioSource* src,
                                                        const float*& outDryPtr,
                                                        const float*& outTunedLPtr,
                                                        const float*& outTunedRPtr,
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
    outTunedLPtr = bypass ? outDryPtr : (snap.tunedSamples ? snap.tunedSamples->data() : outDryPtr);
    outTunedRPtr = bypass ? outDryPtr : (snap.tunedRightSamples ? snap.tunedRightSamples->data() : outTunedLPtr);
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
        if (version != 1 && version != 2) return true;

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
                if (version >= 2 && !input.isExhausted()) {
                    item.vibratoScale   = std::clamp(input.readFloat(), 0.0f, 1.5f);
                    item.formantShiftSt = std::clamp(input.readFloat(), -6.0f, 6.0f);
                    item.gainDb         = std::clamp(input.readFloat(), -12.0f, 12.0f);
                    item.driftFlatten   = std::clamp(input.readFloat(), 0.0f, 1.0f);
                }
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
                                n.vibratoScale = saved.vibratoScale;
                                n.formantShiftSt = saved.formantShiftSt;
                                n.gainDb = saved.gainDb;
                                n.driftFlatten = saved.driftFlatten;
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
                    const bool modified = !n.isUnvoiced &&
                                          (std::abs(n.targetMidi - n.originalMidi) > 0.005f ||
                                           std::abs(n.vibratoScale - 1.0f) > 0.01f ||
                                           std::abs(n.formantShiftSt) > 0.04f ||
                                           std::abs(n.gainDb) > 0.08f ||
                                           n.driftFlatten > 0.01f);
                    if (modified) {
                        ps.edits.push_back({ n.startSec, n.targetMidi, n.vibratoScale,
                                             n.formantShiftSt, n.gainDb, n.driftFlatten });
                    }
                }
                if (!ps.edits.empty() && ps.pid.isNotEmpty()) {
                    packed.push_back(std::move(ps));
                }
            }
        }

        output.writeInt(0x4C545531); // "LTU1"
        output.writeInt(2);          // schema v2 (includes per-note vibrato/formant/gain/drift)
        output.writeInt(static_cast<int>(packed.size()));
        for (const auto& ps : packed) {
            output.writeString(ps.pid);
            output.writeInt(static_cast<int>(ps.edits.size()));
            for (const auto& ed : ps.edits) {
                output.writeDouble(ed.startSec);
                output.writeFloat(ed.targetMidi);
                output.writeFloat(ed.vibratoScale);
                output.writeFloat(ed.formantShiftSt);
                output.writeFloat(ed.gainDb);
                output.writeFloat(ed.driftFlatten);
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
