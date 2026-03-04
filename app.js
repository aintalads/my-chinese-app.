/**
 * =========================================
 * 0. DATA PLACEHOLDER
 * =========================================
 */
const DATA = {
  VOCAB: [],
  SENTENCES: [],
  SENTENCES_BY_LESSON: {},
  CHARS: {},
  FALLBACK_DEFS: {}
};

/**
 * =========================================
 * 1. APP ARCHITECTURE (STATE & STORE)
 * =========================================
 */
// Expose App to global scope immediately for inline event handlers
window.App = null;

const App = {
  state: {
    mode: 'study', // study, sentences, quiz, list, builder, listening
    bookFilter: '1',
    lessonFilter: ['All'],
    shuffle: false,
    currentIndex: 0,
    isFlipped: false,
    ttsRate: 0.45,
    quizType: 'vocab', // vocab or translate
    quizDefOnly: false,
    noPinyin: false,
    noHanziColor: false,
    noTranslation: false,
    separateMode: 'off', // off | all | multiOnly
    fastNext: false,
    listeningHard: false,
    listeningToneTest: false,
    writingShowOutline: true,
    activeList: [],
    showHooks: true,
    builderTokens: [], // For builder mode
    builderAnswer: [],
    quizStats: { correct: 0, total: 0 },
    streak: 0,
    isFinished: false,
    sessionMistakes: [], // Track mistakes for the current session only
    modeCache: {}, // Cache for saving state per mode
    currentExample: null, // Current example sentence for audio playback
    learnedItems: new Set(),
    hideLearned: true
  },
  
  async init() {
    await this.importData();
    this.loadSettings();
    
    // Safety: If mode is sentences/builder but no sentences exist, switch to study
    if ((this.state.mode === 'sentences' || this.state.mode === 'builder') && DATA.SENTENCES.length === 0) {
      this.state.mode = 'study';
    }

    try {
        const learned = JSON.parse(localStorage.getItem('fc_learned_items') || '[]');
        this.state.learnedItems = new Set(learned);
    } catch (e) {
        console.error("Failed to load learned items", e);
    }

    this.updateActiveList();
    
    // Safety: If filter yields no results (e.g. stuck on empty lesson), reset to All
    if (this.state.activeList.length === 0 && DATA.VOCAB.length > 0) {
      console.log("Resetting filter to All because activeList is empty");
      this.state.lessonFilter = ['All'];
      this.updateActiveList();
      this.saveSettings();
    }
    
    UI.init();
    UI.render();
  },

  async importData() {
    // 1. Initialize CHARS database
    // Load dictionary.txt asynchronously if not already loaded
    if (!window.DICTIONARY_DATA) {
        try {
            // Try loading from extras folder as mentioned
            const response = await fetch('extras/dictionary.txt');
            if (response.ok) {
                const text = await response.text();
                window.DICTIONARY_DATA = text.trim().split('\n')
                    .map(line => {
                        try { return JSON.parse(line); } catch (e) { return null; }
                    })
                    .filter(Boolean);
            }
        } catch (e) {
            console.warn('Dictionary load failed:', e);
        }
    }

    // Process Dictionary Data
    if (window.DICTIONARY_DATA && Array.isArray(window.DICTIONARY_DATA)) {
        window.DICTIONARY_DATA.forEach(c => {
            if (!c.character) return;
            DATA.CHARS[c.character] = {
                hanzi: c.character,
                pinyin: Array.isArray(c.pinyin) ? c.pinyin.join(', ') : (c.pinyin || ''),
                def: c.definition || '',
                decomposition: c.decomposition || '',
                radical: c.radical || ''
            };
        });
    }

    // Merge Legacy CHARS_DATA if available
    if (window.CHARS_DATA && Array.isArray(window.CHARS_DATA)) {
        window.CHARS_DATA.forEach(c => {
            const existing = DATA.CHARS[c.hanzi] || {};
            DATA.CHARS[c.hanzi] = {
                ...existing,
                ...c,
                def: c.meaning || existing.def,
                decomposition: c.components || existing.decomposition,
                hook: c.hook || c.hint || existing.hook
            };
        });
    }

    // 2. Import & Normalize VOCAB (Deduplicated)
    const vocabMap = new Map();
    (window.new_vocab || []).forEach(v => {
        const hanzi = v.word || v.hanzi;
        if (!hanzi) return;

        // Create unique key to prevent duplicates
        const key = v.id || `${v.book_id}-${v.lesson_id}-${hanzi}`;
        
        if (!vocabMap.has(key)) {
            vocabMap.set(key, {
                ...v,
                id: key,
                hanzi,
                pinyin: v.pinyin || '',
                def: v.definition || v.def || '',
                lesson: String(v.lesson_id || 0),
                book: String(v.book_id || 1),
                searchKey: Utils.normalizeSearch(`${hanzi}${v.pinyin}${v.definition}`)
            });
        }
    });
    DATA.VOCAB = Array.from(vocabMap.values());

    // 3. Import & Normalize SENTENCES (Rewritten for new structure)
    DATA.SENTENCES = [];
    DATA.SENTENCES_BY_LESSON = {};

    (window.sentences || []).forEach(s => {
        // Normalize Book ID (e.g., "B1" -> "1") and Lesson ID (e.g., "01" -> "1")
        const book = String(s.book_id || '1').replace(/^[a-z]+/i, '');
        const lesson = String(parseInt(s.lesson_id || '0', 10));

        const entry = {
            id: s.source_id,
            zh: s.sentence || '',
            py: s.pinyin || '',
            en: s.english || '',
            book,
            lesson,
            dialogue: s.dialogue_id || 0,
            seq: parseInt(s.sentence_id || 0, 10),
            searchKey: Utils.normalizeSearch(`${s.sentence}${s.pinyin}${s.english}`)
        };

        DATA.SENTENCES.push(entry);

        // Index for fast lookup
        const key = `${book}-${lesson}`;
        if (!DATA.SENTENCES_BY_LESSON[key]) {
            DATA.SENTENCES_BY_LESSON[key] = [];
        }
        DATA.SENTENCES_BY_LESSON[key].push(entry);
    });

    // 5. Apply User Hooks (Load from LocalStorage)
    const userHooks = JSON.parse(localStorage.getItem('fc_user_hooks') || '{}');
    Object.keys(userHooks).forEach(char => {
        if (DATA.CHARS[char]) {
            DATA.CHARS[char].hook = userHooks[char];
        } else {
            DATA.CHARS[char] = { hanzi: char, hook: userHooks[char] };
        }
    });
  },

  loadSettings() {
    const s = localStorage.getItem('fc_settings');
    if (s) {
      try {
        const parsed = JSON.parse(s);
        this.state.bookFilter = parsed.bookFilter || '1';
        this.state.lessonFilter = parsed.lessonFilter || ['All'];
        if (!Array.isArray(this.state.lessonFilter)) this.state.lessonFilter = [this.state.lessonFilter];
        this.state.shuffle = parsed.shuffle || false;
        this.state.ttsRate = parsed.ttsRate || 0.45;
        
        // Fix: Ensure we don't get stuck in translate mode if no sentences exist
        this.state.quizType = (parsed.quizType === 'translate' && DATA.SENTENCES.length > 0) 
          ? 'translate' 
          : 'vocab';
        this.state.quizDefOnly = parsed.quizDefOnly || false;

        this.state.noPinyin = parsed.noPinyin || false;
        this.state.noHanziColor = parsed.noHanziColor || false;
        this.state.noTranslation = parsed.noTranslation || false;
        this.state.separateMode = parsed.separateMode || 'off';
        this.state.fastNext = parsed.fastNext || false;
        this.state.listeningHard = parsed.listeningHard || false;
        this.state.listeningToneTest = parsed.listeningToneTest || false;
        this.state.writingShowOutline = parsed.writingShowOutline ?? true;
        this.state.showHooks = parsed.showHooks ?? true;
        this.state.streak = parsed.streak || 0;
        this.state.hideLearned = parsed.hideLearned !== undefined ? parsed.hideLearned : true;
      } catch (e) {
        console.error("Settings corrupted, resetting.", e);
        localStorage.removeItem('fc_settings');
      }
    }
  },

  saveSettings() {
    localStorage.setItem('fc_settings', JSON.stringify({
      bookFilter: this.state.bookFilter,
      lessonFilter: this.state.lessonFilter,
      shuffle: this.state.shuffle,
      ttsRate: this.state.ttsRate,
      quizType: this.state.quizType,
      quizDefOnly: this.state.quizDefOnly,
      noPinyin: this.state.noPinyin,
      noHanziColor: this.state.noHanziColor,
      noTranslation: this.state.noTranslation,
      separateMode: this.state.separateMode,
      fastNext: this.state.fastNext,
      listeningHard: this.state.listeningHard,
      listeningToneTest: this.state.listeningToneTest,
      writingShowOutline: this.state.writingShowOutline,
      showHooks: this.state.showHooks,
      streak: this.state.streak,
      hideLearned: this.state.hideLearned
    }));
  },

  saveUserHook(char, text) {
    const userHooks = JSON.parse(localStorage.getItem('fc_user_hooks') || '{}');
    if (text && text.trim()) {
        userHooks[char] = text.trim();
    } else {
        delete userHooks[char];
    }
    localStorage.setItem('fc_user_hooks', JSON.stringify(userHooks));
    
    // Update runtime data
    if (!DATA.CHARS[char]) DATA.CHARS[char] = { hanzi: char };
    DATA.CHARS[char].hook = text ? text.trim() : '';
  },

  saveLearned() {
    localStorage.setItem('fc_learned_items', JSON.stringify(Array.from(this.state.learnedItems)));
  },

  updateActiveList() {
    // Source selection based on mode
    let source = [];
    let fromVocab = false;
    if (this.state.mode === 'listening') {
      source = this.state.listeningHard ? DATA.SENTENCES : DATA.VOCAB;
      fromVocab = !this.state.listeningHard;
    } else if (this.state.mode === 'writing') {
      source = DATA.VOCAB;
      fromVocab = true;
    } else if (this.state.mode === 'sentences' || this.state.mode === 'builder' || this.state.quizType === 'translate') {
      source = DATA.SENTENCES;
    } else {
      source = DATA.VOCAB;
      fromVocab = true;
    }

    // Filter
    let filtered;
    filtered = source.filter(i => {
        const bookMatch = this.state.bookFilter === 'All' || String(i.book) === this.state.bookFilter;
        const lessonMatch = this.state.lessonFilter.includes('All') || this.state.lessonFilter.includes(String(i.lesson));
        
        // Filter out learned items if enabled
        const id = i.id || i.hanzi || i.zh;
        const isLearned = this.state.learnedItems.has(id);
        const learnedMatch = !this.state.hideLearned || !isLearned;

        return bookMatch && lessonMatch && learnedMatch;
    });
    
    // Optional: split multi-character vocab into individual character cards
    if (fromVocab) {
      if (this.state.mode === 'writing') {
        // Writing mode requires single characters, so we expand everything
        filtered = Utils.expandVocabToChars(filtered, { includeSingles: true });
      } else if (this.state.separateMode === 'all') {
        filtered = Utils.expandVocabToChars(filtered, { includeSingles: true });
      } else if (this.state.separateMode === 'multiOnly') {
        filtered = Utils.expandVocabToChars(filtered, { includeSingles: false });
      }
    }
    
    // Shuffle
    if (this.state.shuffle) {
      filtered = [...filtered].sort(() => Math.random() - 0.5);
    } else {
      // Sort by book, lesson, and sequence if not shuffled
      filtered.sort((a, b) => {
        if (a.book !== b.book) return a.book.localeCompare(b.book);
        const aL = parseInt(a.lesson) || 0;
        const bL = parseInt(b.lesson) || 0;
        if (aL !== bL) return aL - bL;
        return (a.seq || 0) - (b.seq || 0);
      });
    }

    this.state.activeList = filtered;
    this.state.isFinished = false;
    this.state.currentIndex = 0;
    this.state.sessionMistakes = []; // Reset session mistakes on new list
    this.state.isFlipped = false;
    this.state.quizStats = { correct: 0, total: filtered.length };
    this.state.builderTokens = [];
    this.state.builderAnswer = [];
  },

  markLearned(isLearned) {
    const item = this.state.activeList[this.state.currentIndex];
    if (!item) return;
    
    const id = item.id || item.hanzi || item.zh;
    if (!id) return;

    if (isLearned) {
        this.state.learnedItems.add(id);
        UI.showToast("Marked as Learned");
    } else {
        this.state.learnedItems.delete(id);
        UI.showToast("Marked as Not Learned");
    }
    this.saveLearned();

    if (this.state.hideLearned && isLearned) {
        this.state.activeList.splice(this.state.currentIndex, 1);
        if (this.state.currentIndex >= this.state.activeList.length) {
            this.state.currentIndex = 0;
            if (this.state.activeList.length > 0) {
                UI.showToast("Round complete! Reviewing remaining.");
                if (this.state.shuffle) {
                    this.state.activeList.sort(() => Math.random() - 0.5);
                }
            }
        }
        this.state.isFlipped = false;
        UI.render();
    } else {
        this.next();
    }
  },

  cycleSeparateMode() {
    const order = ['off', 'all', 'multiOnly'];
    const currentIdx = order.indexOf(this.state.separateMode);
    const next = order[(currentIdx + 1) % order.length];
    this.state.separateMode = next;

    const scToggle = document.getElementById('separateCharsToggle');
    if (scToggle) scToggle.checked = next !== 'off';

    this.saveSettings();
    this.state.modeCache = {}; // Clear cache on setting change
    this.updateActiveList();
    UI.render();
  },

  printList() {
    const list = this.state.activeList;
    if (!list || list.length === 0) {
        alert("No vocabulary to print.");
        return;
    }

    // Filter sentences matching current lesson filter
    let sentences = [];
    if (this.state.lessonFilter.includes('All')) {
        sentences = DATA.SENTENCES;
    } else {
        sentences = DATA.SENTENCES.filter(s => this.state.lessonFilter.includes(String(s.lesson)));
    }

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
        alert("Please allow popups to print.");
        return;
    }
    
    let html = `
        <html>
        <head>
            <title>Study List - Lessons ${this.state.lessonFilter.join(', ')}</title>
            <script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"></script>
            <style>
                @import url('https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700&family=Noto+Serif+TC:wght@400;700&display=swap');
                
                @font-face {
                    font-family: 'twkai';
                    src: url('twkai.woff2') format('woff2');
                    src: url('twkai.woff2') format('woff2'), url('twkai') format('woff2');
                    font-weight: normal;
                    font-style: normal;
                    font-display: swap;
                }

                body { font-family: 'Nunito', sans-serif; padding: 20px; color: #333; max-width: 100%; margin: 0 auto; font-size: 12px; }
                h1 { text-align: center; color: #ff7596; margin-bottom: 5px; font-size: 1.4rem; }
                .meta { text-align: center; color: #666; margin-bottom: 15px; font-size: 0.8rem; }
                
                .section-title { 
                    margin-top: 20px; 
                    margin-bottom: 10px; 
                    border-bottom: 2px solid #ff9eb5; 
                    padding-bottom: 5px; 
                    color: #be185d; 
                    font-size: 1rem; 
                    font-weight: 700; 
                    text-transform: uppercase; 
                    letter-spacing: 1px;
                }
                
                table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
                th, td { border-bottom: 1px solid #eee; padding: 4px 6px; text-align: left; vertical-align: top; }
                th { background-color: #fff0f5; color: #be185d; font-weight: 700; border-bottom: 2px solid #ff9eb5; }
                tr:nth-child(even) { background-color: #fcfcfc; }
                
                .hanzi-col { width: 15%; }
                .hanzi { font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; font-size: 1.1rem; font-weight: bold; color: #333; line-height: 1.1; }
                .pinyin { color: #666; font-size: 0.8rem; margin-top: 1px; font-weight: 600; }
                
                .def-col { width: 20%; }
                
                .breakdown-col { width: 35%; }
                .char-info { margin-bottom: 2px; line-height: 1.2; }
                .char-head { font-weight: bold; color: #be185d; font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; }
                .radical { color: #059669; font-size: 0.8rem; background: #ecfdf5; padding: 1px 4px; border-radius: 3px; margin-left: 4px; }
                .decomp { display: block; font-size: 0.8rem; color: #555; margin-top: 1px; }
                
                .hint-col { width: 30%; }
                .hint { font-style: italic; color: #4b5563; font-size: 0.8rem; line-height: 1.3; }
                
                .sentence-item { margin-bottom: 8px; page-break-inside: avoid; border-bottom: 1px dashed #eee; padding-bottom: 4px; }
                .st-zh { font-size: 1rem; font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; margin-bottom: 1px; }
                .st-py { color: #888; font-size: 0.85rem; }
                .st-en { color: #444; font-size: 0.9rem; }
                
                @media print {
                    @page { margin: 1cm; }
                    .no-print { display: none !important; }
                    body { padding: 0; }
                    button { display: none; }
                }
            </style>
        </head>
        <body>
            <div class="no-print" style="position: fixed; top: 10px; right: 10px; display: flex; gap: 10px;">
                <button onclick="window.print()" style="padding:8px 16px; background:#ff7596; color:white; border:none; border-radius:8px; cursor:pointer; font-weight:bold; box-shadow: 0 4px 12px rgba(255, 117, 150, 0.3);">Print</button>
                <button id="download-pdf-btn" style="padding:8px 16px; background:#8b5cf6; color:white; border:none; border-radius:8px; cursor:pointer; font-weight:bold; box-shadow: 0 4px 12px rgba(139, 92, 246, 0.3);">Download PDF</button>
                <button onclick="window.opener.App.exportCSV()" style="padding:8px 16px; background:#3b82f6; color:white; border:none; border-radius:8px; cursor:pointer; font-weight:bold; box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);">Download CSV</button>
            </div>
            
            <div id="print-content">
                <h1>Vocabulary Study List</h1>
                <div class="meta">Lessons: ${this.state.lessonFilter.join(', ')} &bull; ${list.length} Words</div>
                
                <table>
                    <thead>
                        <tr>
                            <th class="hanzi-col">Word</th>
                            <th class="def-col">Meaning</th>
                            <th class="breakdown-col">Breakdown & Radicals</th>
                            <th class="hint-col">Memory Hint</th>
                        </tr>
                    </thead>
                    <tbody>
    `;

    list.forEach(item => {
        const hanzi = item.hanzi || item.zh;
        const pinyin = item.pinyin || item.py;
        const def = item.def || item.en;
        
        let detailsHtml = '';
        const chars = hanzi.replace(/[^\u4e00-\u9fa5]/g, '').split('');
        const uniqueChars = [...new Set(chars)];
        
        uniqueChars.forEach(char => {
            const charData = DATA.CHARS && DATA.CHARS[char];
            if (charData) {
                const radical = charData.radical && charData.radical !== 'N/A' ? charData.radical : '';
                const decomp = charData.decomposition ? (charData.decomposition.level1 || charData.decomposition) : '';
                
                detailsHtml += `<div class="char-info">
                    <span class="char-head">${char}</span>
                    ${radical ? `<span class="radical">${radical}</span>` : ''}
                    ${decomp ? `<span class="decomp">${decomp}</span>` : ''}
                </div>`;
            }
        });

        let hintHtml = '';
        if (item.hook) {
            hintHtml = item.hook;
        } else {
            // Fallback to char hooks
            const charHooks = [];
            uniqueChars.forEach(char => {
                const charData = DATA.CHARS && DATA.CHARS[char];
                if (charData && charData.hook) {
                     charHooks.push(`<strong>${char}:</strong> ${charData.hook}`);
                }
            });
            hintHtml = charHooks.join('<br>');
        }

        html += `
            <tr>
                <td>
                    <div class="hanzi">${hanzi}</div>
                    <div class="pinyin">${Utils.colorPinyin(pinyin)}</div>
                </td>
                <td>${def}</td>
                <td>${detailsHtml || '<span style="color:#ccc">-</span>'}</td>
                <td class="hint">${hintHtml || '<span style="color:#ccc">-</span>'}</td>
            </tr>
        `;
    });

    html += `
                </tbody>
            </table>
    `;

    if (sentences.length > 0) {
        html += `<div class="section-title">Sentences</div>`;
        sentences.forEach(s => {
            html += `
                <div class="sentence-item">
                    <div class="st-zh">${s.zh}</div>
                    <div class="st-py">${Utils.colorPinyin(s.py)}</div>
                    <div class="st-en">${s.en}</div>
                </div>
            `;
        });
    }

    html += `
            </div>
            <script>
                document.getElementById('download-pdf-btn').addEventListener('click', function() {
                    const element = document.getElementById('print-content');
                    const opt = {
                        margin:       10,
                        filename:     'study_list_lessons_${this.state.lessonFilter.join('_')}.pdf',
                        image:        { type: 'jpeg', quality: 0.98 },
                        html2canvas:  { scale: 2 },
                        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
                    };
                    
                    const btn = this;
                    const oldText = btn.innerText;
                    btn.innerText = 'Generating...';
                    btn.style.opacity = '0.7';
                    btn.disabled = true;
                    
                    html2pdf().set(opt).from(element).save().then(() => {
                        btn.innerText = oldText;
                        btn.style.opacity = '1';
                        btn.disabled = false;
                    });
                });
            </script>
        </body>
        </html>
    `;

    printWindow.document.write(html);
    printWindow.document.close();
  },

  exportCSV() {
    const list = this.state.activeList;
    if (!list || list.length === 0) {
      alert("No vocabulary to export.");
      return;
    }

    const escape = (text) => {
        if (!text) return '';
        return '"' + String(text).replace(/"/g, '""') + '"';
    };

    const headers = ['Lesson', 'Hanzi', 'Pinyin', 'Meaning', 'Radical', 'Breakdown', 'Memory Hook'];
    const rows = [headers];

    list.forEach(item => {
        const hanzi = item.hanzi || item.zh || '';
        const pinyin = item.pinyin || item.py || '';
        const def = item.def || item.en || '';
        
        let radicals = [];
        let breakdowns = [];
        
        const chars = hanzi.replace(/[^\u4e00-\u9fa5]/g, '').split('');
        [...new Set(chars)].forEach(char => {
            const charData = DATA.CHARS && DATA.CHARS[char];
            if (charData) {
                if (charData.radical && charData.radical !== 'N/A') radicals.push(`${char}:${charData.radical}`);
                if (charData.decomposition) {
                    const d = charData.decomposition.level1 || charData.decomposition;
                    breakdowns.push(`${char}:${d}`);
                }
            }
        });

        rows.push([item.lesson || '', escape(hanzi), escape(pinyin), escape(def), escape(radicals.join('; ')), escape(breakdowns.join('; ')), escape(item.hook || '')]);
    });

    const csvContent = "data:text/csv;charset=utf-8," + rows.map(e => e.join(",")).join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `study_list_lessons_${this.state.lessonFilter.join('_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  next() {
    if(this.state.activeList.length === 0) return;
    
    // Check for completion in game modes (don't loop)
    const isGameMode = ['quiz', 'listening', 'writing', 'builder'].includes(this.state.mode);
    if (isGameMode && this.state.currentIndex === this.state.activeList.length - 1) {
        this.state.isFinished = true;
        UI.render();
        return;
    }

    const nextIndex = this.state.currentIndex + 1;
    if (nextIndex >= this.state.activeList.length) {
        this.state.currentIndex = 0;
        if (this.state.mode === 'study') {
            UI.showToast("Round complete! Restarting.");
            if (this.state.shuffle) {
                this.state.activeList.sort(() => Math.random() - 0.5);
            }
        }
    } else {
        this.state.currentIndex = nextIndex;
    }

    this.state.isFlipped = false;
    this.state.builderTokens = [];
    this.state.builderAnswer = [];
    UI.render();
  },

  prev() {
    if(this.state.activeList.length === 0) return;
    this.state.currentIndex = (this.state.currentIndex - 1 + this.state.activeList.length) % this.state.activeList.length;
    this.state.isFlipped = false;
    this.state.builderTokens = [];
    this.state.builderAnswer = [];
    UI.render();
  },

  toggleFlip() {
    this.state.isFlipped = !this.state.isFlipped;
    if(this.state.isFlipped) this.speakCurrent();
    UI.updateFlipState();
  },

  speakCurrent() {
    const item = this.state.activeList[this.state.currentIndex];
    if(!item) return;
    
    // Check if showing example
    const card = document.querySelector('.card');
    const isShowingExample = card && card.classList.contains('showing-example');
    
    if (isShowingExample && this.state.currentExample) {
        Utils.speak(this.state.currentExample.zh, this.state.ttsRate);
    } else {
        const text = item.hanzi || item.zh;
        const audioFile = item.audio;
        Utils.speak(text, this.state.ttsRate, audioFile);
    }
  },

  async copyCurrent(e) {
    if (e) e.stopPropagation();
    const item = this.state.activeList[this.state.currentIndex];
    if (!item) return;

    // Check if showing example
    const card = document.querySelector('.card');
    const isShowingExample = card && card.classList.contains('showing-example');

    let text = '';
    if (isShowingExample && this.state.currentExample) {
        text = this.state.currentExample.zh;
    } else {
        text = (item.hanzi || item.zh || item.def || '').replace(/[()]/g, '').trim();
    }

    if (!text) return;

    try {
      await Utils.copyToClipboard(text);
      UI.showCopyFeedback();
    } catch (err) {
      console.error('Copy failed', err);
    }
  },

  setMode(newMode) {
    // Save current state to cache before switching
    this.state.modeCache[this.state.mode] = {
        list: this.state.activeList,
        index: this.state.currentIndex,
        isFinished: this.state.isFinished,
        sessionMistakes: this.state.sessionMistakes
    };

    const container = document.getElementById('mainContainer');
    // Instant switch to prevent "refreshing" feel
    this.state.mode = newMode;
    
    // iOS-style transition: Quick fade out with slight scale down
    container.style.transition = 'opacity 0.15s ease-out, transform 0.15s ease-in';
    container.style.opacity = '0';
    container.style.transform = 'scale(0.95)';
    
    setTimeout(() => {
      try {
        this.state.mode = newMode;
        
        // Restore from cache if available, otherwise generate new
        if (this.state.modeCache[newMode]) {
            this.state.activeList = this.state.modeCache[newMode].list;
            this.state.currentIndex = this.state.modeCache[newMode].index;
            this.state.isFinished = this.state.modeCache[newMode].isFinished || false;
            this.state.sessionMistakes = this.state.modeCache[newMode].sessionMistakes || [];
            // Reset transient states
            this.state.isFlipped = false;
            this.state.builderTokens = [];
            this.state.builderAnswer = [];
        } else {
            this.updateActiveList();
        }

        UI.render();
        UI.updateNavHighlight();
        UI.updateStreak();
      } catch (e) {
        console.error("Render failed:", e);
        container.innerHTML = `<div style="text-align:center; padding:20px; color:red;">Something went wrong.<br><button class="btn-sec" onclick="localStorage.clear(); location.reload();" style="margin-top:10px;">Reset App</button></div>`;
      } finally {
        // Smooth fade in with iOS-style deceleration curve
        requestAnimationFrame(() => {
          container.style.transition = 'opacity 0.25s cubic-bezier(0.2, 0.8, 0.2, 1), transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)';
          container.style.opacity = '1';
          container.style.transform = 'scale(1)';
        });
      }
    }, 150);
    UI.render();
    UI.updateNavHighlight();
    UI.updateStreak();
  },

  async handleCharClick(e, char) {
    e.stopPropagation(); // Prevent card flip
    if (this.animTimeout) clearTimeout(this.animTimeout);
    
    char = char.replace(/[()（）]/g, '').trim();
    if (!char) return;

    const modal = document.getElementById('charModal');
    const detail = document.getElementById('charDetail');
    const relatedContainer = document.getElementById('charRelated');
    const link = document.getElementById('charLink');
    
    // Clear previous content
    detail.innerHTML = '';
    relatedContainer.innerHTML = '';
    link.href = `https://hanzicraft.com/character/${encodeURIComponent(char)}`;

    // --- LOCAL DATA LOOKUP ---
    const charData = DATA.CHARS && DATA.CHARS[char];
    const fallbackDef = DATA.FALLBACK_DEFS && DATA.FALLBACK_DEFS[char];
    
    // Find exact matches in VOCAB (handling variants like 你好/妳好)
    const rawExactMatches = DATA.VOCAB.filter(v => {
        const words = (v.hanzi || '').split('/');
        return words.some(w => {
            const clean = w.replace(/\(.*?\)/g, '').trim();
            return w === char || clean === char;
        });
    });
    
    // Deduplicate and merge exact matches by lesson + pinyin
    const exactMatchesMap = new Map();
    rawExactMatches.forEach(item => {
        const key = `${item.lesson}-${item.pinyin}`;
        if (!exactMatchesMap.has(key)) {
            exactMatchesMap.set(key, { ...item, defs: new Set([item.def]) });
        } else {
            exactMatchesMap.get(key).defs.add(item.def);
        }
    });
    const exactMatches = Array.from(exactMatchesMap.values()).map(item => ({
        ...item,
        def: Array.from(item.defs).join('; ')
    }));

    // If no exact match and no charData, try to find words containing this character as a fallback
    let fallbackFromVocab = null;
    if (exactMatches.length === 0 && !charData && !fallbackDef) {
        const containingWord = DATA.VOCAB.find(v => v.hanzi.includes(char));
        if (containingWord) {
            fallbackFromVocab = {
                pinyin: containingWord.pinyin,
                def: `(From ${containingWord.hanzi}) ${containingWord.def}`,
                lesson: containingWord.lesson,
                book: containingWord.book
            };
        }
    }

    const exactIds = new Set();
    rawExactMatches.forEach(v => {
        v.hanzi.split('/').forEach(w => exactIds.add(w));
    });
    const related = DATA.VOCAB.filter(v => v.hanzi.includes(char) && !exactIds.has(v.hanzi));

    // --- RENDER DETAIL ---
    let html = '';

    // Top Section: Flexbox for perfect centering
    html += `<div class="char-modal-header" style="display:flex; flex-direction:column; justify-content:center; align-items:center; gap:10px; text-align:center; width:100%; margin-bottom:20px;">
                    <div id="strokeOrderContainer"></div>
                    <div id="charDisplay" style="display:none; font-size:100px; text-align:center;">${char}</div>
                    <div id="strokeOrderSpinner" class="spinner hidden"></div>
                    <div id="strokeOrderFallback" class="hidden" style="text-align:center; font-size:0.8rem; color:var(--text-muted);">Animation not available.</div>
                </div>
                <div class="char-modal-info" style="flex:1 1 240px; min-width:200px; width:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; gap:6px;">`;

    if (exactMatches.length > 0) {
        const uniqueDefs = [...new Set(exactMatches.map(item => item.def))];
        const pinyin = exactMatches[0].pinyin;
        // Show lesson badge if only 1 match (otherwise it's in the list below)
        const lessonBadge = exactMatches.length === 1 
            ? `<span style="font-size:0.8rem; background:${Utils.getBookBg(exactMatches[0].book)}; color:${Utils.getBookColor(exactMatches[0].book)}; padding:4px 8px; border-radius:10px; margin-right:8px;">B${exactMatches[0].book} L${exactMatches[0].lesson}</span>` 
            : '';
        html += `<div class="def-pinyin" style="align-items:center;">${lessonBadge}${Utils.colorPinyin(pinyin)}</div>
                 <div class="def-meaning">${uniqueDefs.join('; ')}</div>`;
    } else if (charData) {
        html += `<div class="def-pinyin">${Utils.colorPinyin(charData.pinyin)}</div>
                 <div class="def-meaning">${charData.def}</div>`;
    } else if (fallbackDef) {
        html += `<div class="def-pinyin">${Utils.colorPinyin(fallbackDef.p)}</div>
                 <div class="def-meaning">${fallbackDef.d}</div>`;
    } else if (fallbackFromVocab) {
        html += `<div class="def-pinyin"><span style="font-size:0.8rem; background:${Utils.getBookBg(fallbackFromVocab.book)}; color:${Utils.getBookColor(fallbackFromVocab.book)}; padding:4px 8px; border-radius:10px; margin-right:8px;">B${fallbackFromVocab.book} L${fallbackFromVocab.lesson}</span>${Utils.colorPinyin(fallbackFromVocab.pinyin)}</div>
                 <div class="def-meaning">${fallbackFromVocab.def}</div>`;
    } else {
        html += `<div class="def-meaning" style="font-style:italic; color:var(--text-muted);">Definition not found.</div>`;
    }
    html += `</div></div>`; // Close grid

    // Breakdown Card
    if (charData && (charData.decomposition || charData.radical) && charData.decomposition !== 'Atomic') {
        html += `<div style="margin-top: 24px;">
                    <div style="text-align: center; font-size: 0.8rem; font-weight: 800; color: var(--text-muted); text-transform: uppercase; margin-bottom: 12px; letter-spacing: 1px;">Visual Breakdown</div>
                    <div class="char-modal-card__content">`;
        if (charData.radical && charData.radical !== 'N/A') {
            html += `<div style="margin-bottom: 12px; text-align: center;"><strong>Radical:</strong> ${Utils.createBreakdown(charData.radical)}</div>`;
        }
        if (charData.decomposition) {
            const isObj = typeof charData.decomposition === 'object';
            const level1 = isObj ? charData.decomposition.level1 : charData.decomposition;
            const level2 = isObj ? charData.decomposition.level2 : null;
            const hasDeeperBreakdown = level2 && level1 !== level2;
            
            let breakdownHtml = `<div id="breakdown-l1">`;
            
            // Check if we can parse it as components (contains + or matches pattern "Char (Py: Def)")
            const isParseable = typeof level1 === 'string' && (level1.includes('+') || level1.match(/[\p{Script=Han}]\s*\(.*?:.*\)/u));

            if (isParseable) {
                const parts = level1.split('+').map(p => p.trim());
                breakdownHtml += `<div style="display:flex; flex-wrap:wrap; gap:10px; justify-content:center; align-items:stretch;">`;
                parts.forEach(part => {
                    const match = part.match(/([\p{Script=Han}])\s*\((.*?):\s*(.*?)\)/u);
                    if (match) {
                        const [_, c, p, m] = match;
                        breakdownHtml += `<div class="mini-flashcard" data-action="show-char-details" data-char="${c}">
                                            <div class="mini-flashcard-pinyin">${Utils.colorPinyin(p)}</div>
                                            <div class="mini-flashcard-char">${Utils.createInteractiveHanzi(c, true)}</div>
                                            <div class="mini-flashcard-def">${m}</div>
                                          </div>`;
                    } else {
                        breakdownHtml += `<div class="mini-flashcard" style="justify-content:center;">${Utils.createBreakdown(part)}</div>`;
                    }
                });
                breakdownHtml += `</div>`;
            } else {
                // If not in the "Char (Py: Def)" format, extract Han characters and show as mini-flashcards
                const components = level1.match(/[\p{Script=Han}]/gu) || [];
                if (components.length > 0) {
                    breakdownHtml += `<div style="display:flex; flex-wrap:wrap; gap:10px; justify-content:center; align-items:stretch;">`;
                    components.forEach(c => {
                        const cData = DATA.CHARS[c];
                        const p = cData?.pinyin || DATA.FALLBACK_DEFS[c]?.p || '';
                        const m = cData?.def || DATA.FALLBACK_DEFS[c]?.d || '';
                        breakdownHtml += `<div class="mini-flashcard" data-action="show-char-details" data-char="${c}">
                                            <div class="mini-flashcard-pinyin">${Utils.colorPinyin(p)}</div>
                                            <div class="mini-flashcard-char">${Utils.createInteractiveHanzi(c, true)}</div>
                                            <div class="mini-flashcard-def">${m}</div>
                                          </div>`;
                    });
                    breakdownHtml += `</div>`;
                } else {
                    if (level1.includes('Atomic')) {
                        breakdownHtml += `<div style="width:100%; display:flex; justify-content:center; padding:8px;">
                                            <div style="background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:8px 20px; border-radius:24px; font-size:0.9rem; font-weight:700; display:flex; align-items:center; gap:8px; box-shadow:0 2px 5px rgba(0,0,0,0.03);">
                                                <span style="font-size:1.1rem;">⚛️</span> Atomic Character
                                            </div>
                                          </div>`;
                    } else {
                        breakdownHtml += `<div class="mini-flashcard" style="width:100%; padding:16px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; cursor:default; box-shadow:none;">
                                            <div style="color:var(--text-muted); font-weight:600; font-size:0.9rem; line-height:1.4;">${Utils.createBreakdown(level1)}</div>
                                          </div>`;
                    }
                }
            }

            if (hasDeeperBreakdown) {
                breakdownHtml += ` <span class="tap-more" data-action="toggle-breakdown">(more)</span>`;
            }
            breakdownHtml += `</div>`;
            
            if (hasDeeperBreakdown) {
                breakdownHtml += `<div id="breakdown-l2" style="display:none; margin-top:8px;"><strong>Etymology:</strong> ${Utils.createBreakdown(level2)} <span class="tap-more" data-action="toggle-breakdown">(back)</span></div>`;
            }
            
            html += `<div style="padding-top:8px; border-top:1px solid rgba(0,0,0,0.05);">${breakdownHtml}</div>`;
        }
        html += `</div></div>`;
    }

    // Hook Card
    let activeHook = charData ? charData.hook : '';
    // Fallback to vocab hook if available (e.g. if defined in vocab but not char data)
    if (!activeHook && exactMatches.length > 0) {
        const matchWithHook = exactMatches.find(m => m.hook);
        if (matchWithHook) activeHook = matchWithHook.hook;
    }

    // Hook Card (Always show to allow editing)
    html += `<div class="char-modal-card" style="background:rgba(255,255,255,0.6); backdrop-filter:blur(5px); -webkit-backdrop-filter:blur(5px); border-radius:24px; border:1px solid rgba(255,255,255,0.8); box-shadow:0 8px 20px rgba(236, 72, 153, 0.1); padding:20px; margin-top:20px;">
                <div class="char-modal-card__title" style="color: #be185d; font-weight:700; font-size:0.9rem; text-transform:uppercase; letter-spacing:1px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:center;">
                    <span style="display:flex; align-items:center; gap:6px;">💡 Memory Hook</span>
                    <button class="edit-hook-btn" data-action="edit-hook" data-char="${char}" style="position:relative; right:auto;" title="Edit Hook">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                    </button>
                </div>
                <div id="hook-display-${char}" class="char-modal-card__content" style="font-size:1.05rem; color:#444; line-height:1.6;">
                    ${activeHook ? Utils.createBreakdown(activeHook) : '<span style="color:#999; font-size:0.9rem; font-style:italic;">No memory hook. Click pencil to add one.</span>'}
                </div>
                <div id="hook-editor-${char}" style="display:none; margin-top:10px;">
                    <textarea id="hook-input-${char}" class="quiz-input" style="width:100%; min-height:80px; padding:10px; font-size:1rem; text-align:left; border-radius:12px; background:white; border:1px solid #fbcfe8;" placeholder="Enter memory hook...">${activeHook || ''}</textarea>
                    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:8px; align-items:center;">
                        <button class="btn-sec" data-action="cancel-edit-hook" data-char="${char}" style="padding:6px 12px; font-size:0.85rem; background:white;">Cancel</button>
                        <button class="btn-main" data-action="save-hook" data-char="${char}" style="padding:6px 12px; font-size:0.85rem;">Save</button>
                    </div>
                </div>
             </div>`;

    detail.innerHTML = html;

    // --- STROKE ORDER ANIMATION (after rendering) ---
    const strokeOrderContainer = document.getElementById('strokeOrderContainer');
    const display = document.getElementById('charDisplay');
    const strokeOrderFallback = document.getElementById('strokeOrderFallback');
    const strokeOrderSpinner = document.getElementById('strokeOrderSpinner');

    if (char.length === 1 && typeof HanziWriter !== 'undefined' && /[\u4e00-\u9fa5]/.test(char)) {
        strokeOrderContainer.style.display = 'none';
        display.style.display = 'none';
        strokeOrderFallback.classList.add('hidden');
        strokeOrderSpinner.classList.remove('hidden');
        
        this.animTimeout = setTimeout(() => {
            strokeOrderContainer.innerHTML = '';
            const writer = HanziWriter.create('strokeOrderContainer', char, {
                width: 150, height: 150, padding: 5, showOutline: true,
                strokeAnimationSpeed: 1, delayBetweenStrokes: 100,
                strokeColor: '#ff9eb5', radicalColor: '#8b5cf6',
                onLoadCharDataSuccess: () => {
                    strokeOrderSpinner.classList.add('hidden');
                    strokeOrderContainer.style.display = 'block';
                    loop();
                },
                onLoadCharDataError: () => {
                    strokeOrderSpinner.classList.add('hidden');
                    strokeOrderContainer.style.display = 'none';
                    display.style.display = '';
                    strokeOrderFallback.classList.remove('hidden');
                }
            });
            
            const loop = () => {
                writer.animateCharacter({ onComplete: () => { this.animTimeout = setTimeout(loop, 2000); } });
            };
            strokeOrderContainer.onclick = () => { if (this.animTimeout) clearTimeout(this.animTimeout); loop(); };
        }, 200);
    } else {
        strokeOrderContainer.style.display = 'none';
        display.style.display = '';
        strokeOrderFallback.classList.add('hidden');
        strokeOrderSpinner.classList.add('hidden');
    }

    // --- RENDER RELATED ---
    let relatedHtml = '';
    
    // Only show "In This Course" list if there are multiple entries (e.g. different lessons or pronunciations)
    if (exactMatches.length > 1) {
        const listItems = exactMatches.map(item => `
            <div style="display:flex; align-items:center; gap:12px; padding:12px; margin-bottom:8px; background:#f9fafb; border-radius:12px;">
                <span style="font-weight:800; color:${Utils.getBookColor(item.book)}; font-size:0.85rem; background:white; padding:4px 8px; border-radius:8px; box-shadow:0 2px 4px rgba(0,0,0,0.03); white-space:nowrap;">B${item.book} L${item.lesson}</span>
                <div style="flex:1;">
                    <div style="font-size:0.95rem; color:var(--text-main); line-height:1.3; font-weight:600;">${item.def}</div>
                    <div style="font-size:0.85rem; color:var(--text-muted); margin-top:2px;">${Utils.colorPinyin(item.pinyin)}</div>
                </div>
            </div>
        `).join('');
        
        relatedHtml += `<details class="accordion-item expanded" open>
                          <summary class="accordion-header">
                              <span>In This Course</span>
                              <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                          </summary>
                          <div class="accordion-content"><div class="accordion-inner">${listItems}</div></div>
                        </details>`;
    }

    if (related.length > 0) {
      const listItems = related.map(item => `
        <div style="display:flex; align-items:center; padding:10px; margin-bottom:8px; background:white; border:1px solid #f0f0f0; border-radius:12px; box-shadow:0 2px 5px rgba(0,0,0,0.02); transition:transform 0.2s;" onmouseover="this.style.transform='translateY(-2px)'" onmouseout="this.style.transform='translateY(0)'">
            <span style="font-size:0.75rem; font-weight:800; color:${Utils.getBookColor(item.book)}; background:${Utils.getBookBg(item.book)}; padding:2px 6px; border-radius:6px; margin-right:10px; white-space:nowrap;">B${item.book} L${item.lesson}</span>
            <span class="related-hanzi" style="font-size:1.5rem; margin-right:12px; min-width:40px; font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; color:var(--text-main);">${Utils.createInteractiveHanzi(item.hanzi, false)}</span>
            <div style="display:flex; flex-direction:column; line-height:1.3; flex:1;">
                <span class="related-pinyin" style="font-size:0.9rem; font-weight:700; margin-bottom:2px;">${Utils.colorPinyin(item.pinyin)}</span>
                <span class="related-def" style="font-size:0.85rem; color:var(--text-muted); white-space:normal; line-height:1.2;">${item.def}</span>
            </div>
        </div>
      `).join('');
      
      relatedHtml += `<details class="accordion-item">
                        <summary class="accordion-header">
                            <span>Related Words <span style="font-weight:400; color:var(--text-muted); margin-left:4px;">(${related.length})</span></span>
                            <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                        </summary>
                        <div class="accordion-content"><div class="accordion-inner">${listItems}</div></div>
                      </details>`;
    }
    
    // --- NEW: Same Radical Section ---
    let sameRadicalHtml = '';

    if (charData && charData.radicalChar) {
        const myRadical = charData.radicalChar;
        
        if (DATA.CHARS) {
            const matches = Object.keys(DATA.CHARS).filter(k => {
                if (k === char) return false;
                const entry = DATA.CHARS[k];
                return entry.radicalChar === myRadical;
            });

            if (matches.length > 0) {
                const chips = matches.map(c => `<span class="mini-flashcard" data-action="show-char-details" data-char="${c}" style="width:44px; height:44px; min-width:auto; padding:0; display:inline-flex; align-items:center; justify-content:center; margin:0;"><span class="mini-flashcard-char" style="font-size:1.6rem; margin:0;">${c}</span></span>`).join('');
                sameRadicalHtml = `<details class="accordion-item">
                                     <summary class="accordion-header">
                                        <span>Same Radical: <span class="interactive-char" data-action="show-char-details" data-char="${myRadical}" style="font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; font-size:1.2rem; vertical-align:middle;">${myRadical}</span></span>
                                        <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                                     </summary>
                                     <div class="accordion-content"><div class="accordion-inner" style="display:flex; flex-wrap:wrap; gap:8px;">${chips}</div></div>
                                   </details>`;
            }
        }
    }
    // --- NEW: Shared Components Section ---
    let sharedComponentsHtml = '';
    
    // 1. Find characters that CONTAIN this character (Super-compounds)
    if (DATA.CHARS) {
        const containingChars = Object.keys(DATA.CHARS).filter(k => {
            if (k === char) return false;
            const entry = DATA.CHARS[k];
            return entry.components && entry.components.includes(char);
        });
        
        if (containingChars.length > 0) {
            const chips = containingChars.map(c => `<span class="mini-flashcard" data-action="show-char-details" data-char="${c}" style="width:44px; height:44px; min-width:auto; padding:0; display:inline-flex; align-items:center; justify-content:center; margin:0;"><span class="mini-flashcard-char" style="font-size:1.6rem; margin:0;">${c}</span></span>`).join('');
            sharedComponentsHtml += `<details class="accordion-item">
                                     <summary class="accordion-header">
                                        <span>Used In</span>
                                        <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                                     </summary>
                                     <div class="accordion-content"><div class="accordion-inner" style="display:flex; flex-wrap:wrap; gap:8px;">${chips}</div></div>
                                  </details>`;
        }
    }

    // 2. Find characters that SHARE a component (Siblings)
    if (charData && charData.components) {
        let componentsList = [];
        if (Array.isArray(charData.components)) {
            componentsList = charData.components;
        } else if (typeof charData.components === 'string') {
            // Extract only Hanzi characters, ignoring letters, punctuation, etc.
            componentsList = charData.components.match(/[\u4e00-\u9fa5]/g) || [];
        }

        const uniqueComponents = [...new Set(componentsList)].filter(c => c !== char);
        const componentMatches = {};

        uniqueComponents.forEach(comp => {
            if (!DATA.CHARS) return;
            const matches = Object.keys(DATA.CHARS).filter(k => {
                if (k === char) return false;
                const entry = DATA.CHARS[k];
                return entry.components && entry.components.includes(comp);
            });

            if (matches.length > 0) {
                componentMatches[comp] = matches;
            }
        });

        if (Object.keys(componentMatches).length > 0) {
            let compCardsHtml = '';
            for (const comp in componentMatches) {
                const matches = componentMatches[comp];
                const matchChips = matches.map(c => `<span class="mini-flashcard" data-action="show-char-details" data-char="${c}" style="width:44px; height:44px; min-width:auto; padding:0; display:inline-flex; align-items:center; justify-content:center; margin:0;"><span class="mini-flashcard-char" style="font-size:1.6rem; margin:0;">${c}</span></span>`).join('');
                compCardsHtml += `<details class="accordion-item">
                                     <summary class="accordion-header">
                                        <span>Shared Component: <span class="interactive-char" data-action="show-char-details" data-char="${comp}" style="font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; font-size:1.2rem; vertical-align:middle; color:var(--primary-dark); background:var(--primary-soft); padding:2px 6px; border-radius:6px; margin:0 4px;">${comp}</span> <span style="font-weight:400; color:var(--text-muted);">(${matches.length})</span></span>
                                        <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                                     </summary>
                                     <div class="accordion-content"><div class="accordion-inner" style="display:flex; flex-wrap:wrap; gap:8px;">${matchChips}</div></div>
                                  </details>`;
            }
            sharedComponentsHtml += compCardsHtml;
        }
    }

    // --- NEW: Example Sentences Section ---
    let examplesHtml = '';
    // Find sentences containing this char
    // Limit to 5 to avoid performance issues
    const charSentences = DATA.SENTENCES.filter(s => s.zh.includes(char)).slice(0, 5);
    
    if (charSentences.length > 0) {
        const listItems = charSentences.map(s => `
            <div style="padding:10px; margin-bottom:8px; background:white; border:1px solid #f0f0f0; border-radius:12px;">
                <div style="font-size:0.75rem; color:#94a3b8; font-weight:700; margin-bottom:4px;">B${s.book} L${s.lesson}</div>
                <div style="font-size:1.1rem; font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; color:var(--text-main); margin-bottom:2px;">${Utils.createInteractiveHanzi(s.zh, false)}</div>
                <div style="font-size:0.85rem; color:var(--text-muted); font-style:italic;">${s.en}</div>
            </div>
        `).join('');
        
        examplesHtml = `<details class="accordion-item">
                          <summary class="accordion-header">
                              <span>Examples <span style="font-weight:400; color:var(--text-muted); margin-left:4px;">(${charSentences.length})</span></span>
                              <svg class="accordion-icon" viewBox="0 0 24 24" width="20" height="20"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" fill="currentColor"/></svg>
                          </summary>
                          <div class="accordion-content"><div class="accordion-inner">${listItems}</div></div>
                        </details>`;
    }

    relatedContainer.innerHTML = relatedHtml + sameRadicalHtml + sharedComponentsHtml + examplesHtml;

    const modalContent = document.getElementById('charModalContent');
    if (modalContent) modalContent.scrollTop = 0;
    modal.classList.add('open');
  }
};

/**
 * =========================================
 * 2. UI RENDERER
 * =========================================
 */
const UI = {
  container: document.getElementById('mainContainer'),
  
  init() {
    this.container = document.getElementById('mainContainer');
    if (!this.container) {
        console.error("Main container not found. Check HTML ID 'mainContainer'.");
        return;
    }

    // --- Theme Injection: Cute & Soft ---
    if (!document.getElementById('theme-styles')) {
        const style = document.createElement('style');
        style.id = 'theme-styles';
        style.innerHTML = `
            @import url('https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&family=Noto+Serif+TC:wght@400;700&display=swap');
            
            @font-face {
                font-family: 'twkai';
                src: url('twkai.woff2') format('woff2');
                src: url('twkai.woff2') format('woff2'), url('twkai') format('woff2');
                font-weight: normal;
                font-style: normal;
                font-display: swap;
            }
            
            body {
                background-color: transparent !important;
            }
            
            /* Glassmorphism Cards (Pink Theme) */
            .listening-card, .nav-popup, .char-modal-card {
                background: var(--glass) !important;
                border: 1px solid rgba(255, 255, 255, 0.4) !important;
                box-shadow: var(--shadow-lg) !important;
                border-radius: var(--radius) !important;
                backdrop-filter: blur(20px) !important;
                -webkit-backdrop-filter: none !important;
                color: var(--text-main);
            }
            
            /* Buttons - Soft Pink Style */
            .listening-audio-btn, .listening-opt-btn, .nav-popup-btn {
                border-radius: 30px !important;
                background: rgba(255, 255, 255, 0.8) !important;
                color: var(--text-main);
                border: none !important;
                box-shadow: 0 4px 15px rgba(255, 158, 181, 0.2) !important;
                transition: all 0.2s ease !important;
                font-weight: 600;
            }

            /* Active / Pressed State */
            .listening-audio-btn:active, .listening-opt-btn:active, .nav-popup-btn:active {
                transform: scale(0.96) !important;
                background: white !important;
                box-shadow: 0 2px 8px rgba(255, 158, 181, 0.1) !important;
            }
            
            .nav-popup-btn.active {
                background: var(--primary) !important;
                color: white !important;
                box-shadow: 0 4px 12px rgba(255, 158, 181, 0.4) !important;
            }

            /* New Course Selector Modal */
            .course-modal {
                background: rgba(255, 255, 255, 0.9);
                backdrop-filter: blur(20px);
                -webkit-backdrop-filter: blur(20px);
                border-radius: 32px;
                padding: 24px;
                width: 90%;
                max-width: 420px;
                box-shadow: 0 20px 50px rgba(255, 158, 181, 0.3);
                border: 1px solid rgba(255, 255, 255, 0.8);
                display: flex;
                flex-direction: column;
                gap: 20px;
                max-height: 80vh;
                animation: modalPop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
            }
            @keyframes modalPop {
                0% { opacity: 0; transform: scale(0.9) translateY(20px); }
                100% { opacity: 1; transform: scale(1) translateY(0); }
            }
            .book-tabs {
                display: flex; gap: 10px; overflow-x: auto; padding: 4px;
                scrollbar-width: none;
                margin: 0 -4px;
            }
            .book-tabs::-webkit-scrollbar { display: none; }
            .book-tab {
                padding: 10px 20px; border-radius: 24px; 
                background: rgba(255,255,255,0.5); color: var(--text-muted);
                font-weight: 700; cursor: pointer; white-space: nowrap; 
                border: 1px solid transparent; transition: all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1);
                font-size: 0.95rem;
            }
            .book-tab:hover { background: white; color: var(--primary); transform: translateY(-2px); }
            .book-tab.active { 
                background: var(--primary); color: white; 
                box-shadow: 0 4px 15px rgba(255, 158, 181, 0.4);
                transform: scale(1.05);
            }
            
            .lesson-grid-scroll {
                display: grid; grid-template-columns: repeat(auto-fill, minmax(64px, 1fr)); gap: 12px;
                overflow-y: auto; padding: 8px; flex: 1;
            }
            .lesson-option {
                aspect-ratio: 1; display: flex; align-items: center; justify-content: center;
                background: rgba(255,255,255,0.6); border: 2px solid transparent; border-radius: 20px;
                font-weight: 700; color: var(--text-main); cursor: pointer; 
                transition: all 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
                font-size: 1.1rem;
            }
            .lesson-option:hover { 
                border-color: var(--primary-soft); color: var(--primary); background: white; 
                transform: translateY(-3px) scale(1.05);
                box-shadow: 0 8px 20px rgba(255, 158, 181, 0.2);
            }
            .lesson-option.active { 
                background: var(--primary); color: white; border-color: var(--primary); 
                box-shadow: 0 8px 25px rgba(255, 158, 181, 0.5); 
                transform: scale(1.1);
            }
            .lesson-option.all-opt { 
                aspect-ratio: auto; grid-column: 1 / -1; padding: 14px; 
                background: linear-gradient(135deg, #fff0f5 0%, #fff 100%);
                color: var(--primary);
                border-radius: 24px;
            }
            .lesson-option.all-opt.active {
                background: linear-gradient(135deg, var(--primary) 0%, var(--primary-dark) 100%);
                color: white;
            }
            
            .listening-audio-btn.playing {
                color: var(--primary) !important;
                transform: scale(0.98);
                background: white !important;
            }
            
            /* Inputs - Glass Style */
            .quiz-input, .listening-input, textarea {
                background: rgba(255, 255, 255, 0.8) !important;
                border: 2px solid transparent !important;
                border-radius: 50px !important;
                box-shadow: inset 0 2px 4px rgba(255, 158, 181, 0.1) !important;
                color: var(--text-main) !important;
            }
            .quiz-input:focus, .listening-input:focus {
                background: white !important;
                border-color: var(--primary) !important;
                box-shadow: 0 0 0 4px rgba(255, 158, 181, 0.2) !important;
            }
            
            /* Restore Card Face Shadow */
            .card__face {
                box-shadow: var(--shadow-lg) !important;
                background: var(--glass) !important;
            }
            
            .card-container:hover {
                transform: none !important;
            }
            @keyframes pulseGlow {
                0% { box-shadow: 0 0 15px rgba(255, 117, 150, 0.3); }
                50% { box-shadow: 0 0 35px rgba(255, 117, 150, 0.6); }
                100% { box-shadow: 0 0 15px rgba(255, 117, 150, 0.3); }
            }
            .card:hover .card__face {
                animation: pulseGlow 2s infinite ease-in-out !important;
            }
            
            .list-item {
                background: var(--glass) !important;
                box-shadow: 0 4px 10px rgba(255, 158, 181, 0.1) !important;
                border-radius: 20px !important;
                margin-bottom: 15px !important;
                border: none !important;
            }
            
            
            /* iOS-style Animations */
            @keyframes iosFadeIn {
                from { opacity: 0; transform: scale(0.96); }
                to { opacity: 1; transform: scale(1); }
            }
            .fade-in {
                animation: iosFadeIn 0.3s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
            }
            
            /* REDESIGNED LISTENING MODE */
            .listening-wrapper {
                width: 100%;
                height: 100%;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 15px;
                box-sizing: border-box;
            }
            .listening-card {
                width: 100%;
                max-width: 460px;
                /* Styles handled by shared glassmorphism class */
                overflow: hidden;
                display: flex;
                flex-direction: column;
                transition: all 0.3s ease;
                max-height: 90vh;
            }
            .listening-header {
                padding: 25px 20px 5px 20px;
                display: flex;
                justify-content: center;
                width: 100%;
                box-sizing: border-box;
                flex-shrink: 0;
            }
            .listening-content { 
                padding: 10px 20px 25px 20px; 
                display: flex; 
                flex-direction: column; 
                align-items: center; 
                gap: 15px; 
                width: 100%; 
                box-sizing: border-box;
                overflow-y: auto;
            }

            .listening-audio-btn {
                width: 100%; max-width: 360px; height: 72px; border-radius: 20px;
                display: flex; align-items: center; justify-content: center;
                color: var(--primary); cursor: pointer;
                transition: all 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
                border: none;
                flex-shrink: 0;
            }
            .listening-audio-btn:hover {
                transform: translateY(-2px);
                box-shadow: 0 8px 20px rgba(255, 158, 181, 0.3) !important;
            }

            .listening-options-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; }
            .listening-options-grid.single { grid-template-columns: 1fr; }

            .listening-opt-btn {
                padding: 12px; border-radius: 24px; text-align: center;
                cursor: pointer; transition: all 0.2s;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                height: 100px;
                animation: slideUpFade 0.6s cubic-bezier(0.16, 1, 0.3, 1) backwards;
                position: relative;
            }
            .listening-opt-btn:hover {
                transform: translateY(-3px);
                box-shadow: 0 8px 20px rgba(255, 158, 181, 0.3) !important;
            }
            @keyframes slideUpFade {
                0% { opacity: 0; transform: translateY(20px) scale(0.96); }
                100% { opacity: 1; transform: translateY(0) scale(1); }
            }
            .listening-opt-btn.correct { background: #ecfdf5 !important; color: #059669 !important; border: 2px solid #10b981 !important; }
            .listening-opt-btn.wrong { background: #fef2f2 !important; color: #b91c1c !important; border: 2px solid #ef4444 !important; animation: shake 0.4s; }
            .listening-options-grid.single .listening-opt-btn {
                height: auto;
                min-height: 80px;
            }
            
            .listening-pinyin {
                font-size: 0.9rem; color: var(--text-muted);
                max-height: 0; opacity: 0; overflow: hidden;
                transition: all 0.4s cubic-bezier(0.16, 1, 0.3, 1);
            }
            .listening-opt-btn.revealed .listening-pinyin { max-height: 30px; opacity: 1; margin-top: 4px; }

            /* Quiz Mode Progress */
            .quiz-wrapper {
                width: 100%; height: 100%; display: flex; flex-direction: column; 
                align-items: center; justify-content: center; padding: 20px; box-sizing: border-box;
            }
            .quiz-header {
                width: 100%; max-width: 460px; margin-bottom: 20px;
                display: flex; flex-direction: column; align-items: center; gap: 8px;
            }
            .quiz-stats {
                color: var(--text-muted); font-size: 0.8rem; font-weight: 800; letter-spacing: 1px;
            }
            .quiz-content { width: 100%; display: flex; flex-direction: column; align-items: center; }
            
            /* Hide Streak Badge */
            #streakBadge {
                display: none !important;
            }
            
            /* Card Face Layout for Clean Transitions */
            .card__face {
                display: grid !important;
                place-items: center;
                width: 100%;
                height: 100%;
            }

            .face-content {
                grid-area: 1 / 1;
                width: 100%;
                height: 100%;
                display: flex;
                flex-direction: column;
                align-items: center;
                transition: opacity 0.3s ease, transform 0.3s ease;
                backface-visibility: hidden;
                overflow-y: auto;
                padding: 20px;
                scrollbar-width: thin;
                scrollbar-color: #ffd1dc transparent;
            }
            
            .face-content::-webkit-scrollbar { width: 6px; }
            .face-content::-webkit-scrollbar-track { background: transparent; }
            .face-content::-webkit-scrollbar-thumb { background: #ffd1dc; border-radius: 10px; }
            .face-content::-webkit-scrollbar-thumb:hover { background: #ff9eb5; }
            
            .vocab-content {
                opacity: 1;
                transform: scale(1);
            }
            
            .example-content {
                opacity: 0;
                transform: scale(0.95);
                pointer-events: none;
            }
            
            /* State: Showing Example */
            .card.showing-example .vocab-content {
                opacity: 0;
                transform: scale(1.05);
            }
            
            .card.showing-example .example-content {
                opacity: 1;
                transform: scale(1);
                pointer-events: auto;
            }
            
            /* Card Animation */
            .card-container {
                transition: transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1);
                z-index: 10;
            }
            
            .card {
                width: 100%;
                height: 100%;
            }
                pointer-events: auto;
            }
            
            /* Card Group - Container for Card + Example Button */
            .card-group {
                position: relative;
                z-index: 5;
            }
            
           .example-zh { font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif !important; font-size: 2.2rem; color: var(--text-main); margin-bottom: 15px; line-height: 1.3; }
            
            .interactive-char, #charDisplay, .list-hanzi, .hanzi-display, .word-chip, .mini-flashcard-char { font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif !important; }
            .list-hanzi { font-size: 1.6rem; font-weight: bold; margin-right: 10px; }
            
            .example-py { color: var(--primary); font-size: 1.1rem; font-weight: 700; margin-bottom: 8px; }
            .example-en { color: var(--text-muted); font-size: 1rem; font-style: italic; line-height: 1.4; }
            
            /* Modern Side Navigation */
            .nav-zone {
                position: relative;
                width: auto;
                min-width: 80px;
                height: 100%;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                z-index: 20;
                pointer-events: auto;
                -webkit-tap-highlight-color: transparent;
                flex-shrink: 0;
            }
            .nav-zone.left { justify-content: flex-end; padding-right: 10px; }
            .nav-zone.right { justify-content: flex-start; padding-left: 10px; }
            
            .nav-arrow {
                width: 50px;
                height: 50px;
                background: rgba(255, 255, 255, 0.3);
                backdrop-filter: blur(4px);
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                color: var(--primary);
                opacity: 0.7;
                transform: scale(1);
                transition: all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1);
                border: 1px solid rgba(255, 255, 255, 0.5);
            }
            .nav-zone:hover .nav-arrow {
                opacity: 1;
                transform: scale(1.15);
                background: rgba(255, 255, 255, 0.9);
                box-shadow: 0 8px 20px rgba(236, 72, 153, 0.25);
                color: var(--primary-dark);
            }
            .nav-zone:active .nav-arrow {
                transform: scale(0.95);
                background: white;
            }
            
            @media (max-width: 768px) {
                .nav-zone { min-width: 60px; }
                .nav-arrow { width: 44px; height: 44px; opacity: 0.8; }
            }

            /* Navigation Bar Spacing */
            .nav-bar {
                width: 94%;
                max-width: 500px;
                margin-left: auto;
                margin-right: auto;
                border-radius: 20px;
            }

            /* New styles for Examples */
            .lesson-badge {
                font-size: 0.75rem;
                background: #fff7ed;
                color: #d97706;
                padding: 4px 10px;
                border-radius: 12px;
                margin-bottom: 8px;
                font-weight: 700;
                display: inline-block;
                border: 1px solid #ffedd5;
            }
            .more-examples-btn {
                background: white;
                border: 1px solid #e2e8f0;
                color: var(--text-muted);
                padding: 6px 14px;
                border-radius: 20px;
                font-size: 0.8rem;
                margin-top: 12px;
                cursor: pointer;
                transition: all 0.2s;
                font-weight: 600;
            }
            .more-examples-btn:hover {
                background: #f8fafc;
                color: var(--primary);
                border-color: var(--primary-soft);
            }
            .more-examples-list {
                margin-top: 12px;
                width: 100%;
                text-align: left;
                padding: 10px;
                background: rgba(255,255,255,0.5);
                border-radius: 12px;
            }
            .extra-example {
                margin-bottom: 12px;
                padding-bottom: 12px;
                border-bottom: 1px dashed rgba(0,0,0,0.1);
            }
            .extra-example:last-child { border-bottom: none; margin-bottom: 0; padding-bottom: 0; }
            .ex-meta { font-size: 0.7rem; color: #94a3b8; font-weight: 700; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px; }
            .ex-zh { font-family: 'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; font-size: 1.1rem; color: var(--text-main); line-height: 1.4; }
            .ex-en { font-size: 0.85rem; color: #64748b; font-style: italic; margin-top: 2px; }

            /* Mobile Mode Adjustments */
            @media (max-width: 768px) {
                .card-group, .card-container {
                    max-width: 85vw !important;
                    width: 85vw !important;
                    height: 60vh !important;
                    aspect-ratio: auto !important;
                }
                
                /* Override inline font sizes for Vocab Cards */
                .vocab-content .hanzi-display { font-size: 2.5rem !important; }
                .vocab-content .pinyin-display { font-size: 1rem !important; }
                .vocab-content .def-display { font-size: 0.95rem !important; }
                
                /* Invisible Navigation Zones */
                .nav-zone {
                    position: absolute !important;
                    top: 0;
                    bottom: 0;
                    width: 25% !important;
                    min-width: auto !important;
                    z-index: 100;
                    opacity: 0 !important;
                    background: transparent !important;
                    border: none !important;
                }
                .nav-zone.left { left: 0; }
                .nav-zone.right { right: 0; }
                .nav-arrow { display: none !important; }
                
                /* Ensure wrapper is relative for absolute positioning */
                .study-static-wrapper, .card-wrapper {
                    position: relative !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    // --- Popup Menu Styles ---
    if (!document.getElementById('popup-styles')) {
        const popupStyle = document.createElement('style');
        popupStyle.id = 'popup-styles';
        popupStyle.innerHTML = `
            .nav-popup {
                /* Initial state: scaled down and slightly lower */
                transform: translateX(-50%) translateY(8px) scale(0.9);
                position: absolute; 
                transform: translateX(-50%) scale(0.9);
                transform-origin: bottom center; 
                /* Glass styles inherited from shared class */
                background: var(--glass);
                background: rgba(255, 255, 255, 0.95);
                backdrop-filter: blur(20px);
                -webkit-backdrop-filter: blur(20px);
                
                border: none;
                border-radius: 20px;
                box-shadow: var(--shadow-lg);
                
                border: 1px solid rgba(255,255,255,0.5);
                border-radius: 24px;
                box-shadow: 0 10px 30px rgba(0,0,0,0.15);
                padding: 8px;
                display: flex;
                flex-direction: column;
                gap: 4px;
                opacity: 0;
                pointer-events: none;
                
                /* Smooth Spring Animation */
                transition: 
                    opacity 0.2s ease,
                    transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
                
                transition: all 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
                z-index: 1000;
                min-width: 130px;
                min-width: 160px;
            }
            .nav-popup.active {
                opacity: 1;
                pointer-events: auto;
                transform: translateX(-50%) translateY(0) scale(1);
                transform: translateX(-50%) scale(1);
            }
            .nav-popup-btn {
                background: transparent;
                border: none;
                padding: 10px 14px;
                border-radius: 14px;
                color: var(--text-main);
                font-weight: 600;
                padding: 12px 16px;
                border-radius: 16px;
                color: #64748b;
                font-weight: 700;
                font-family: 'Nunito', sans-serif;
                font-size: 1rem;
                font-size: 0.95rem;
                cursor: pointer;
                transition: all 0.2s cubic-bezier(0.25, 0.8, 0.25, 1);
                transition: all 0.2s;
                text-align: left;
                display: flex;
                align-items: center;
                gap: 10px;
                gap: 12px;
                width: 100%;
                position: relative;
            }
            .nav-popup-btn .indicator {
                display: none;
            }
            .nav-popup-btn:hover {
                background: rgba(255,255,255,0.5);
                color: var(--primary);
                background: #f8fafc;
                color: #334155;
            }
            .nav-popup-btn span:not(.indicator) {
                transition: transform 0.2s ease;
            }
            .nav-popup-btn:hover span:not(.indicator) {
                transform: translateX(6px);
            }
            .nav-popup-btn.active {
                background: var(--primary);
                color: var(--primary);
                color: white;
                font-weight: 700;
                background: #fff1f2;
                color: #be185d;
            }
            .nav-popup-btn.active .indicator {
                background: var(--primary);
                background: white;
                box-shadow: 0 0 0 3px rgba(255,255,255,0.3);
                transform: scale(1.2);
            .nav-popup-btn svg {
                width: 20px;
                height: 20px;
                opacity: 0.6;
            }
            /* Arrow at bottom */
            .nav-popup::after {
                display: none;
            }
            .nav-popup.top-aligned {
                transform-origin: top center;
                transform: translateX(-50%) translateY(-8px) scale(0.9);
            }
            .nav-popup.top-aligned.active {
                transform: translateX(-50%) translateY(0) scale(1);
            }
            .nav-popup.top-aligned::after {
                bottom: auto;
                top: -6px;
            }
            .nav-popup.side-aligned {
                transform-origin: top left;
                transform: translateX(-15px) scale(0.9);
                opacity: 0;
                transition: opacity 0.2s ease, transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
            }
            .nav-popup.side-aligned.active {
                transform: translateX(0) scale(1);
            .nav-popup-btn.active svg {
                opacity: 1;
            }
            .nav-popup.side-aligned::after {
                display: none;
            }
            
            /* Grid for Lesson Picker */
            .lesson-grid {
                display: grid;
                grid-template-columns: repeat(4, 1fr);
                gap: 6px;
                padding: 4px;
            }
            .lesson-btn {
                background: rgba(255,255,255,0.5);
                border: none;
                border-radius: 8px;
                padding: 8px 0;
                color: var(--text-main);
                font-weight: 600;
                cursor: pointer;
                transition: all 0.2s;
                font-family: 'Nunito', sans-serif;
            }
            .lesson-btn:hover {
                background: var(--primary);
                color: white;
            }
            .lesson-btn.active {
                background: var(--primary);
                color: white;
                box-shadow: 0 2px 8px rgba(236, 72, 153, 0.3);
            }
        `;
        document.head.appendChild(popupStyle);
    }

    // Force UI to fit viewport and center content
    document.body.style.minHeight = '100vh';
    document.body.style.overflowX = 'hidden';
    document.body.style.display = 'flex';
    document.body.style.flexDirection = 'column';
    
    this.container.style.flex = '1';
    this.container.style.display = 'flex';
    this.container.style.flexDirection = 'column';
    this.container.style.justifyContent = 'center';
    this.container.style.alignItems = 'center';
    this.container.style.overflowY = 'auto';
    this.container.style.webkitOverflowScrolling = 'touch';

    // Nav Listeners (Modified for Popups)
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const mode = btn.dataset.mode;
        // Define sub-modes for each main button
        const subModes = {
            'study': [
                { label: 'Cards', mode: 'study', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V6h16v12zM6 10h12v2H6zm0 4h8v2H6z"/></svg>' },
                { label: 'List', mode: 'list', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z"/></svg>' }
            ],
            'sentences': [
                { label: 'Read', mode: 'sentences', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>' },
                { label: 'Build', mode: 'builder', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z"/></svg>' }
            ],
            'quiz': [
                { label: 'Quiz', mode: 'quiz', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75l-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z"/></svg>' },
                { label: 'Listen', mode: 'listening', icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 3v9.28c-.47-.17-.97-.28-1.5-.28C8.01 12 6 14.01 6 16.5S8.01 21 10.5 21c2.31 0 4.2-1.75 4.45-4H15V6h4V3h-7z"/></svg>' }
            ]
        };

        if (subModes[mode]) {
            e.stopPropagation(); // Prevent closing immediately
            this.showNavPopup(btn, subModes[mode]);
        } else {
            App.setMode(mode);
        }
      });
    });

    // Close popups when clicking elsewhere
    document.addEventListener('click', () => {
        this.closePopups();
    });

    // Settings Listeners
    document.getElementById('settingsBtn')?.addEventListener('click', () => {
      const settingsContent = document.getElementById('settingsModalContent');
      if (settingsContent) settingsContent.scrollTop = 0;
      document.getElementById('settingsModal').classList.add('open');
    });
    document.getElementById('shuffleBtn')?.addEventListener('click', () => {
      const btn = document.getElementById('shuffleBtn');
      btn.classList.add('shuffling');
      setTimeout(() => btn.classList.remove('shuffling'), 500);
      
      App.state.shuffle = !App.state.shuffle;
      btn.classList.toggle('active', App.state.shuffle);
      App.state.modeCache = {}; // Clear cache on shuffle change
      App.saveSettings();
      App.updateActiveList();
      UI.render();
    });

    // Lesson Selector
    document.getElementById('lessonBadge')?.addEventListener('click', (e) => {
      e.stopPropagation();
      UI.showCourseSelector();
    });

    // Modal Close Buttons
    document.querySelectorAll('.modal-overlay').forEach(modal => {
      const closeBtn = modal.querySelector('.modal-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          modal.classList.remove('open');
        });
      }
    });
    
    // Speed Buttons
    document.querySelectorAll('.speed-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        App.state.ttsRate = parseFloat(btn.dataset.rate);
        UI.updateSpeedButtons();
        App.saveSettings();
      });
    });

    // Quiz Type Toggle
    const qToggle = document.getElementById('quizTypeToggle');
    if (qToggle) {
        qToggle.checked = App.state.quizType === 'translate';
        qToggle.addEventListener('change', (e) => {
          App.state.quizType = e.target.checked ? 'translate' : 'vocab';
          App.state.modeCache = {}; // Clear cache
          App.saveSettings();
          App.updateActiveList();
          UI.updateNavVisibility();
          UI.render();
        });
    }

    // Definition Only Toggle
    const qdToggle = document.getElementById('quizDefOnlyToggle');
    if (qdToggle) {
        qdToggle.checked = App.state.quizDefOnly;
        qdToggle.addEventListener('change', (e) => {
          App.state.quizDefOnly = e.target.checked;
          App.saveSettings();
          if (App.state.mode === 'quiz') UI.render();
        });
    }

    // No Pinyin Toggle
    const npToggle = document.getElementById('noPinyinToggle');
    if (npToggle) {
        npToggle.checked = App.state.noPinyin;
        npToggle.addEventListener('change', (e) => {
          App.state.noPinyin = e.target.checked;
          App.saveSettings();
          UI.render();
        });
    }

    // No Hanzi Color Toggle
    const nhcToggle = document.getElementById('noHanziColorToggle');
    if (nhcToggle) {
        nhcToggle.checked = App.state.noHanziColor;
        nhcToggle.addEventListener('change', (e) => {
          App.state.noHanziColor = e.target.checked;
          App.saveSettings();
          UI.render();
        });
    }

    // No Translation Toggle
    const ntToggle = document.getElementById('noTranslationToggle');
    if (ntToggle) {
        ntToggle.checked = App.state.noTranslation;
        ntToggle.addEventListener('change', (e) => {
          App.state.noTranslation = e.target.checked;
          App.saveSettings();
          UI.render();
        });
    }
    
    // Separate Characters Toggle
    const scToggle = document.getElementById('separateCharsToggle');
    if (scToggle) {
        scToggle.checked = App.state.separateMode !== 'off';
        scToggle.addEventListener('change', (e) => {
          App.state.separateMode = e.target.checked ? 'all' : 'off';
          App.state.modeCache = {}; // Clear cache
          App.saveSettings();
          App.updateActiveList();
          UI.render();
        });
    }

    // Fast Next Toggle
    const fnToggle = document.getElementById('fastNextToggle');
    if (fnToggle) {
        fnToggle.checked = App.state.fastNext;
        fnToggle.addEventListener('change', (e) => {
          App.state.fastNext = e.target.checked;
          App.saveSettings();
        });
    }

    // Tone Test Toggle
    const ltToggle = document.getElementById('listeningToneTestToggle');
    if (ltToggle) {
        ltToggle.checked = App.state.listeningToneTest;
        ltToggle.addEventListener('change', (e) => {
          App.state.listeningToneTest = e.target.checked;
          App.saveSettings();
          if (App.state.mode === 'listening') {
             UI.render();
          }
        });
    }

    // Writing Guidelines Toggle
    const wgToggle = document.getElementById('writingGuidelinesToggle');
    if (wgToggle) {
        wgToggle.checked = App.state.writingShowOutline;
        wgToggle.addEventListener('change', (e) => {
          App.state.writingShowOutline = e.target.checked;
          App.saveSettings();
          if (App.state.mode === 'writing') UI.render();
        });
    }

    // Listening Hard Mode Toggle
    const lhToggle = document.getElementById('listeningHardToggle');
    if (lhToggle) {
        lhToggle.checked = App.state.listeningHard;
        lhToggle.addEventListener('change', (e) => {
          App.state.listeningHard = e.target.checked;
          App.state.modeCache = {}; // Clear cache
          App.saveSettings();
          if (App.state.mode === 'listening') {
             App.updateActiveList();
             UI.render();
          }
        });
    }

    // Show Hooks Toggle
    const shToggle = document.getElementById('showHooksToggle');
    if (shToggle) {
        shToggle.checked = App.state.showHooks;
        shToggle.addEventListener('change', (e) => {
          App.state.showHooks = e.target.checked;
          App.saveSettings();
          UI.render();
        });
    }

    // Clear Review List Button
    document.getElementById('clearReviewBtn')?.addEventListener('click', () => {
        App.clearReviewList();
    });

    // Add listener for the character modal specifically to handle nested lookups
    const charModal = document.getElementById('charModal');
    if (charModal) {
        charModal.addEventListener('click', (e) => {
            const target = e.target;
            const actionTarget = target.closest('[data-action="show-char-details"]');
            if (actionTarget) {
                e.stopPropagation();
                const char = actionTarget.dataset.char;
                if (char) {
                    // Re-call the handler to refresh the modal with the new character's data.
                    App.handleCharClick(e, char);
                }
            }
            
            // NEW: Handle breakdown toggle inside modal
            const toggleTarget = target.closest('[data-action="toggle-breakdown"]');
            if (toggleTarget) {
                 e.stopPropagation();
                 const l1 = document.getElementById('breakdown-l1');
                 const l2 = document.getElementById('breakdown-l2');
                 if (l1 && l2) {
                     const isL2Visible = l2.style.display !== 'none';
                     l1.style.display = isL2Visible ? 'block' : 'none';
                     l2.style.display = isL2Visible ? 'none' : 'block';
                 }
            }
        });

        // NEW: Smooth Accordion Logic (Open & Close)
        charModal.addEventListener('click', (e) => {
            const summary = e.target.closest('summary');
            if (!summary) return;
            
            const details = summary.parentElement;
            if (!details) return;
            
            e.preventDefault();

            // Clear any pending close timer if user clicks rapidly
            if (details._closeTimer) {
                clearTimeout(details._closeTimer);
                details._closeTimer = null;
            }

            if (details.classList.contains('expanded')) {
                // Close
                details.classList.remove('expanded');
                details._closeTimer = setTimeout(() => {
                    details.removeAttribute('open');
                    details._closeTimer = null;
                }, 300);
            } else {
                // Open
                details.setAttribute('open', '');
                // Force reflow to enable transition
                void details.offsetHeight;
                details.classList.add('expanded');
            }
        });

        // NEW: Edit Hook Logic
        charModal.addEventListener('click', (e) => {
            const target = e.target;
            
            // Edit Button
            const editBtn = target.closest('[data-action="edit-hook"]');
            if (editBtn) {
                const char = editBtn.dataset.char;
                document.getElementById(`hook-display-${char}`).style.display = 'none';
                document.getElementById(`hook-editor-${char}`).style.display = 'block';
                editBtn.style.display = 'none';
                
                // Auto-expand and focus
                const ta = document.getElementById(`hook-input-${char}`);
                if (ta) {
                    ta.focus();
                    ta.style.height = 'auto';
                    ta.style.height = ta.scrollHeight + 'px';
                }
            }
            
            // Cancel Button
            const cancelBtn = target.closest('[data-action="cancel-edit-hook"]');
            if (cancelBtn) {
                const char = cancelBtn.dataset.char;
                // Re-render modal to reset state (simplest way to discard changes and restore view)
                App.handleCharClick(e, char);
            }
            
            // Save Button
            const saveBtn = target.closest('[data-action="save-hook"]');
            if (saveBtn) {
                const char = saveBtn.dataset.char;
                const val = document.getElementById(`hook-input-${char}`).value;
                App.saveUserHook(char, val);
                App.handleCharClick(e, char); // Refresh view
            }
        });

        // Auto-expand textarea on input
        charModal.addEventListener('input', (e) => {
            if (e.target.tagName === 'TEXTAREA' && e.target.id.startsWith('hook-input-')) {
                e.target.style.height = 'auto';
                e.target.style.height = e.target.scrollHeight + 'px';
            }
        });
    }

    // Delegated Event Listeners for dynamic content
    this.container.addEventListener('click', (e) => {
      const target = e.target;
      const actionTarget = target.closest('[data-action]');
      if (!actionTarget) return;

      const action = actionTarget.dataset.action;
      
      switch (action) {
        case 'toggle-flip':
          App.toggleFlip();
          break;
        case 'prev':
          App.prev();
          break;
        case 'next':
          App.next();
          break;
        case 'show-char-details':
          e.stopPropagation(); // Prevent card flip if char is on a card
          const char = actionTarget.dataset.char;
          if (char) App.handleCharClick(e, char);
          break;
        case 'toggle-breakdown':
          const l1 = document.getElementById('breakdown-l1');
          const l2 = document.getElementById('breakdown-l2');
          if (l1 && l2) {
              const isL2Visible = l2.style.display !== 'none';
              l1.style.display = isL2Visible ? 'block' : 'none';
              l2.style.display = isL2Visible ? 'none' : 'block';
          }
          break;
        case 'speak':
          const text = actionTarget.dataset.text;
          if (text) Utils.speak(text, App.state.ttsRate);
          break;
        case 'speak-example':
          e.stopPropagation();
          if (App.state.currentExample) {
             Utils.speak(App.state.currentExample.zh, App.state.ttsRate);
          }
          break;
      }
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      const isField = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);
      
      if (!isField && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        App.cycleSeparateMode();
        return;
      }

      if (!isField && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        // Play example audio if available
        if (App.state.currentExample) {
            Utils.speak(App.state.currentExample.zh, App.state.ttsRate);
        }
        return;
      }

      if (!isField && (e.key === 'm' || e.key === 'M')) {
        if (App.state.mode === 'study') App.markLearned(true);
      }

      if (!isField && (e.key === 'n' || e.key === 'N')) {
        if (App.state.mode === 'study') App.markLearned(false);
      }

      if (App.state.mode === 'quiz') return; // Disable other shortcuts in quiz mode
      if (isField) return;
      if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        App.copyCurrent();
        return;
      }
      if (e.key === 'ArrowLeft') App.prev();
      if (e.key === 'ArrowRight') App.next();
      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        App.toggleFlip();
      }
    });

    // Initialize UI State
    document.getElementById('shuffleBtn')?.classList.toggle('active', App.state.shuffle);
    this.updateLessonBadge();
    this.updateSpeedButtons();
    this.updateStreak();
    this.updateNavVisibility();
  },

  showNavPopup(btn, options) {
    // Close any existing popups
    this.closePopups();

    const popup = document.createElement('div');
    popup.className = 'nav-popup';
    
    options.forEach(opt => {
        const item = document.createElement('button');
        item.className = 'nav-popup-btn';
        item.innerHTML = `${opt.icon || ''}<span>${opt.label}</span>`;
        if (App.state.mode === opt.mode) item.classList.add('active');
        
        item.onclick = (e) => {
            e.stopPropagation();
            App.setMode(opt.mode);
            this.closePopups();
        };
        popup.appendChild(item);
    });

    // Append to button's parent or body and position it
    // For simplicity and z-index handling, appending to body is often safer, 
    // but we need to position it relative to the button.
    document.body.appendChild(popup);
    
    const rect = btn.getBoundingClientRect();
    // Position above the button
    popup.style.left = `${rect.left + rect.width / 2}px`;
    popup.style.bottom = `${window.innerHeight - rect.top + 14}px`; // Gap for arrow
    popup.style.bottom = `${window.innerHeight - rect.top + 15}px`; 

    // Trigger animation
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            popup.classList.add('active');
        });
    });
  },

  showCourseSelector() {
      // Remove existing if any
      const existing = document.getElementById('course-selector-modal');
      if (existing) existing.remove();

      const overlay = document.createElement('div');
      overlay.id = 'course-selector-modal';
      overlay.className = 'modal-overlay open';
      overlay.style.cssText = `
          position: fixed; top: 0; left: 0; width: 100%; height: 100%;
          background: rgba(20, 20, 30, 0.2); backdrop-filter: blur(6px);
          z-index: 2000; display: flex; align-items: center; justify-content: center;
          opacity: 0; transition: opacity 0.3s ease;
      `;
      
      const books = Array.from(new Set(DATA.VOCAB.map(v => String(v.book)))).sort();
      let currentBook = App.state.bookFilter;
      
      const content = document.createElement('div');
      content.className = 'course-modal';
      
      const render = () => {
          const lessons = Array.from(new Set(
            DATA.VOCAB.filter(v => String(v.book) === currentBook).map(v => String(v.lesson))
          )).sort((a, b) => Number(a) - Number(b));
          
          const isCurrentBookActive = (currentBook === App.state.bookFilter);
          const activeLessons = isCurrentBookActive ? App.state.lessonFilter : [];

          content.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom:10px;">
                <div style="font-weight:800; font-size:1.4rem; color:var(--text-main); letter-spacing:-0.5px;">Select Course</div>
                <button class="btn-icon" id="closeCourseModal" style="width:36px; height:36px; background:rgba(0,0,0,0.05); color:var(--text-muted);">✕</button>
            </div>
            <div class="book-tabs">
                ${books.map(b => `<div class="book-tab ${b === currentBook ? 'active' : ''}" data-book="${b}">Book ${b}</div>`).join('')}
            </div>
            <div class="lesson-grid-scroll">
                <div class="lesson-option all-opt ${isCurrentBookActive && activeLessons.includes('All') ? 'active' : ''}" data-lesson="All">All Lessons</div>
                ${lessons.map(l => `<div class="lesson-option ${isCurrentBookActive && activeLessons.includes(l) ? 'active' : ''}" data-lesson="${l}">${l}</div>`).join('')}
            </div>
          `;
          
          // Bind Events
          content.querySelector('#closeCourseModal').onclick = () => overlay.click();
          
          content.querySelectorAll('.book-tab').forEach(btn => {
              btn.onclick = () => { currentBook = btn.dataset.book; render(); };
          });
          
          content.querySelectorAll('.lesson-option').forEach(btn => {
              btn.onclick = () => {
                  const l = btn.dataset.lesson;
                  App.state.bookFilter = currentBook;
                  
                  if (l === 'All') {
                      App.state.lessonFilter = ['All'];
                  } else {
                      // Toggle logic
                      if (App.state.lessonFilter.includes('All')) App.state.lessonFilter = [];
                      if (App.state.lessonFilter.includes(l)) {
                          App.state.lessonFilter = App.state.lessonFilter.filter(x => x !== l);
                      } else {
                          App.state.lessonFilter.push(l);
                      }
                      if (App.state.lessonFilter.length === 0) App.state.lessonFilter = ['All'];
                  }
                  
                  App.saveSettings();
                  App.updateActiveList();
                  UI.updateLessonBadge();
                  UI.render();
                  render(); // Re-render to show active state
              };
          });
      };
      
      render();
      overlay.appendChild(content);
      document.body.appendChild(overlay);
      
      requestAnimationFrame(() => overlay.style.opacity = '1');
      
      overlay.onclick = (e) => {
          if (e.target === overlay) {
              overlay.style.opacity = '0';
              setTimeout(() => overlay.remove(), 200);
          }
      };
  },

  closePopups() {
    document.querySelectorAll('.nav-popup').forEach(p => {
        p.classList.remove('active');
        setTimeout(() => p.remove(), 200);
    });
  },

  updateNavHighlight() {
    document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
    let target = App.state.mode;
    // Map sub-modes to main tabs
    if (target === 'list') target = 'study';
    if (target === 'builder') target = 'sentences';
    if (target === 'listening') target = 'quiz';
    const btn = document.querySelector(`.nav-item[data-mode="${target}"]`);
    if (btn) btn.classList.add('active');
  },

  updateFlipState() {
    const card = document.querySelector('.card');
    if(card) {
      if (App.state.isFlipped) card.classList.add('flipped');
      else card.classList.remove('flipped');
    }
  },

  updateSpeedButtons() {
    document.querySelectorAll('.speed-btn').forEach(btn => {
      const rate = parseFloat(btn.dataset.rate);
      btn.classList.toggle('active', rate === App.state.ttsRate);
    });
  },

  updateStreak() {
    const el = document.getElementById('streakBadge');
    if(el) {
        const isGame = ['quiz', 'listening'].includes(App.state.mode);
        el.style.display = isGame ? 'flex' : 'none';
        
        el.innerHTML = `🔥 ${App.state.streak}`;
        
        if (App.state.streak > 10) {
          el.classList.add('streak-high');
          el.style.transform = ''; // Clear inline transform to let animation take over
        } else {
          el.classList.remove('streak-high');
          if(App.state.streak > 0) {
              el.style.transform = 'scale(1.2)';
              setTimeout(() => el.style.transform = 'scale(1)', 200);
          }
        }
    }
  },

  updateNavVisibility() {
    const studyBtn = document.querySelector('.nav-item[data-mode="study"]');
    if (App.state.quizType === 'translate' && DATA.SENTENCES.length > 0) {
      studyBtn.style.display = 'none';
      if (App.state.mode === 'study') App.setMode('sentences');
    } else {
      studyBtn.style.display = 'flex';
    }
  },

  showCopyFeedback() {
    const btn = document.getElementById('copyBtn');
    if (!btn) return;
    const originalTitle = btn.dataset.title || 'Copy (c)';
    btn.dataset.title = originalTitle;
    btn.classList.add('copied');
    btn.title = 'Copied!';
    btn.setAttribute('aria-label', 'Copied!');
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.title = originalTitle;
      btn.setAttribute('aria-label', 'Copy (c)');
    }, 1200);
  },

  showToast(msg) {
    let toast = document.getElementById('appToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'appToast';
        toast.style.cssText = `
            position: fixed; bottom: 80px; left: 50%; transform: translateX(-50%);
            background: rgba(0,0,0,0.7); color: white; padding: 10px 20px;
            border-radius: 20px; font-size: 0.9rem; pointer-events: none;
            opacity: 0; transition: opacity 0.3s; z-index: 3000;
        `;
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
        toast.style.opacity = '0';
    }, 1500);
  },

  render() {
    if (!this.container) return;

    // Layout Adjustment for List Mode
    if (App.state.mode === 'list') {
        this.container.style.justifyContent = 'flex-start';
        this.container.style.paddingTop = '20px';
    } else {
        this.container.style.justifyContent = 'center';
        this.container.style.paddingTop = '0';
    }

    // Optimization: Check if we can reuse DOM for Study Mode
    const isStudyMode = App.state.mode === 'study';
    const hasStudyContainer = this.container.querySelector('.card-container') && !this.container.querySelector('.card-container').style.maxWidth;
    const isListeningMode = App.state.mode === 'listening';
    const hasListeningContainer = this.container.querySelector('.listening-wrapper');
    
    if (!(isStudyMode && hasStudyContainer) && !(isListeningMode && hasListeningContainer)) {
        this.container.innerHTML = '';
    }
    
    if (App.state.activeList.length === 0) {
      if (App.state.hideLearned && App.state.learnedItems.size > 0 && App.state.mode === 'study') {
          this.container.innerHTML = `
            <div style="text-align:center; padding:40px; color:var(--text-main);">
                <div style="font-size:4rem; margin-bottom:20px;">🎉</div>
                <h2>All items learned!</h2>
                <p style="color:var(--text-muted); margin-bottom:20px;">Great job clearing the list.</p>
                <button class="btn-sec" onclick="App.state.hideLearned=false; App.saveSettings(); App.updateActiveList(); UI.render();">Review All</button>
            </div>`;
      } else {
          this.container.innerHTML = `<div style="text-align:center; margin-top:50px; color:var(--text-muted)">No items found for this filter.</div>`;
      }
      return;
    }

    // Safety: Ensure index is valid
    if (App.state.currentIndex >= App.state.activeList.length) {
        App.state.currentIndex = 0;
    }

    let item = App.state.activeList[App.state.currentIndex];
    
    // Safety: If item is undefined, reset index or show error
    if (!item) {
        console.error("Item is undefined at index", App.state.currentIndex);
        App.state.currentIndex = 0;
        item = App.state.activeList[0];
        if (!item) return;
    }
    
    if (App.state.isFinished) {
        this.renderSummary();
        return;
    }

    // Update Global Progress Bar
    const globalProg = document.getElementById('globalProgressBar');
    if (globalProg) {
        const showProgress = ['study', 'sentences', 'quiz', 'listening', 'writing', 'builder'].includes(App.state.mode);
        if (showProgress && App.state.activeList.length > 0) {
            globalProg.style.display = 'flex';
            const pct = ((App.state.currentIndex + 1) / App.state.activeList.length) * 100;
            const fill = globalProg.querySelector('.global-progress-fill');
            if (fill) fill.style.width = `${pct}%`;
            
            // Update Text inside Progress Bar
            const textEl = globalProg.querySelector('.global-progress-text');
            if (textEl) textEl.textContent = `${App.state.currentIndex + 1} / ${App.state.activeList.length}`;
            
            // Trigger Pulse Animation (only if index changed)
            if (globalProg.dataset.lastIndex !== String(App.state.currentIndex)) {
                globalProg.classList.remove('pulse-animation');
                void globalProg.offsetWidth; // Trigger reflow
                globalProg.classList.add('pulse-animation');
                globalProg.dataset.lastIndex = App.state.currentIndex;
            }
        } else {
            globalProg.style.display = 'none';
        }
    }

    if (App.state.mode === 'study') this.renderStudy(item);
    else if (App.state.mode === 'sentences') this.renderSentences(item);
    else if (App.state.mode === 'quiz') this.renderQuiz(item);
    else if (App.state.mode === 'builder') this.renderBuilder(item);
    else if (App.state.mode === 'listening') this.renderListening(item);
    else if (App.state.mode === 'writing') this.renderWriting(item);
    else if (App.state.mode === 'list') this.renderList();
  },

  renderStudy(item) {
    const pinyinStyle = App.state.noPinyin ? 'display:none' : 'font-size: 1.5rem; margin-bottom: 0.5rem;';

    // 1. Robust Logic to find example sentence
    // Split by slash or comma to handle variants like "你好/妳好"
    const searchTerms = item.hanzi
        .split(/[\/，,]/) 
        .map(t => t.replace(/[（(].*?[）)]/g, '').trim())
        .filter(t => t.length > 0);

    let primaryExample = null;
    let otherExamples = [];
    let isFromOtherLesson = false;

    if (searchTerms.length > 0 && DATA.SENTENCES.length > 0) {
        // Find all matches
        const allMatches = DATA.SENTENCES.filter(s => searchTerms.some(term => s.zh.includes(term)));
        
        // Split into current lesson vs others
        const currentLessonMatches = allMatches.filter(s => String(s.book) === String(item.book) && String(s.lesson) === String(item.lesson));
        const otherLessonMatches = allMatches.filter(s => !(String(s.book) === String(item.book) && String(s.lesson) === String(item.lesson)));

        if (currentLessonMatches.length > 0) {
            // Prioritize current lesson
            primaryExample = currentLessonMatches[0];
            // Others from current lesson + all from other lessons
            otherExamples = [...currentLessonMatches.slice(1), ...otherLessonMatches];
        } else if (otherLessonMatches.length > 0) {
            // Fallback to other lessons
            primaryExample = otherLessonMatches[0];
            otherExamples = otherLessonMatches.slice(1);
            isFromOtherLesson = true;
        }
    }

    // Save for audio playback
    App.state.currentExample = primaryExample;

    // Check if static structure exists
    let studyWrapper = this.container.querySelector('.study-static-wrapper');
    
    if (!studyWrapper) {
        this.container.innerHTML = `
            <div class="study-static-wrapper" style="width:100%; height:100%; display:flex; justify-content:center; align-items: center; position: relative;">
                
                <div class="nav-zone left" data-action="prev">
                    <div class="nav-arrow">
                        <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
                    </div>
                </div>

                <div style="flex: 1; display: flex; justify-content: center; align-items: center; min-width: 0; padding: 20px 0;">
                    <div class="card-group" style="width: 100%; max-width: 380px; aspect-ratio: 1/1; position: relative; z-index: 5;">
                        <div class="card-container" style="width: 100%; height: 100%; position: relative; z-index: 10;">
                            <div class="card" data-action="toggle-flip">
                                <div class="card__face card__face--front"></div>
                                <div class="card__face card__face--back"></div>
                            </div>
                        </div>
                        <div id="exampleBtnContainer"></div>
                    </div>
                </div>

                <div class="nav-zone right" data-action="next">
                    <div class="nav-arrow">
                        <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
                    </div>
                </div>
            </div>
        `;
        studyWrapper = this.container.querySelector('.study-static-wrapper');
    }

    // Update wrapper class
    if (primaryExample) {
        studyWrapper.classList.add('has-example');
    } else {
        studyWrapper.classList.remove('has-example');
    }

    // Update Card Content
    const frontFace = studyWrapper.querySelector('.card__face--front');
    const backFace = studyWrapper.querySelector('.card__face--back');
    const card = studyWrapper.querySelector('.card');
    
    // Reset flip state
    if (App.state.isFlipped) card.classList.add('flipped');
    else card.classList.remove('flipped');
    
    card.classList.remove('showing-example');

    // Render Front
    frontFace.innerHTML = `
        <div class="face-content vocab-content">
            <div style="margin: auto; width: 100%; display: flex; flex-direction: column; align-items: center;">
                <div class="hanzi-display" style="font-size: 4.8rem;">${Utils.createInteractiveHanzi(item.hanzi, false)}</div>
            </div>
        </div>
    `;

    // Render Back
    backFace.innerHTML = `
        <div class="face-content vocab-content">
            <div style="margin: auto; width: 100%; display: flex; flex-direction: column; align-items: center;">
                <div class="pinyin-display" style="${pinyinStyle}">${Utils.colorPinyin(item.pinyin)}</div>
                <div class="hanzi-display" style="font-size: 4.8rem; margin: 0 0 1rem 0;">${Utils.colorHanzi(item.hanzi)}</div>
                <div class="def-display" style="font-size: 1.4rem; ${App.state.noTranslation ? 'display:none' : ''}">${item.def}</div>
                ${App.state.showHooks && item.hook ? `<div class="memory-hook" style="margin-top:15px; font-size:0.95rem; color:#be185d; font-weight:600; background:rgba(255,255,255,0.6); backdrop-filter:blur(5px); -webkit-backdrop-filter:blur(5px); padding:10px 20px; border-radius:20px; box-shadow:0 4px 15px rgba(236, 72, 153, 0.15); display:inline-flex; align-items:center; gap:6px;"><span>💡</span> <span>${item.hook}</span></div>` : ''}
                ${primaryExample ? `
                <div class="example-section" style="margin-top: 25px; width: 100%; border-top: 2px dashed rgba(255, 117, 150, 0.2); padding-top: 20px; text-align: center;">
                    <div class="example-zh" style="font-size: 1.8rem; margin-bottom: 8px; line-height: 1.3;">${Utils.createInteractiveHanzi(primaryExample.zh, false, item.hanzi)}</div>
                    <div class="example-py" style="font-size: 1rem; color: #888; margin-bottom: 4px; ${App.state.noPinyin ? 'display:none' : ''}">${Utils.colorPinyin(primaryExample.py)}</div>
                    <div class="example-en" style="font-size: 1rem; color: #666; font-style: italic; ${App.state.noTranslation ? 'display:none' : ''}">${primaryExample.en}</div>
                </div>
                ` : ''}
            </div>
        </div>
    `;
    
    // Bind Example Button
    const btnContainer = studyWrapper.querySelector('#exampleBtnContainer');
    btnContainer.innerHTML = '';
  },

  renderSentences(item) {
    // Always clear for sentences as structure might vary slightly or it's less critical
    this.container.innerHTML = '';
    
    // Sentences start with English (Front), reveal Chinese (Back) usually, 
    // but for reading practice: Chinese (Front) -> Pinyin/Eng (Back)
    const pinyinStyle = App.state.noPinyin ? 'display:none' : 'font-size:1.3rem; margin-bottom:0.5rem';
    const zhHTML = Utils.createInteractiveHanzi(item.zh, false);

    const html = `
      <div class="card-wrapper fade-in" style="width:100%; height:100%; display:flex; justify-content:center; align-items:center; position:relative;">
        
        <div class="nav-zone left" data-action="prev">
            <div class="nav-arrow">
                <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
            </div>
        </div>

        <div class="card-container" style="flex: 1; width: 100%; max-width: 480px; aspect-ratio: 1.8 / 1; position: relative; z-index:5; min-width: 0;">
            <div class="card" data-action="toggle-flip">
            <div class="card__face card__face--front">
                <div class="face-content">
                    <div style="margin: auto; width: 100%; display: flex; flex-direction: column; align-items: center;">
                        <div class="hanzi-display" style="font-size:2.2rem">${zhHTML}</div>
                    </div>
                </div>
            </div>
            <div class="card__face card__face--back">
                <div class="face-content">
                    <div style="margin: auto; width: 100%; display: flex; flex-direction: column; align-items: center;">
                        <div class="pinyin-display" style="${pinyinStyle}">${Utils.colorPinyin(item.py)}</div>
                        <div class="hanzi-display" style="font-size:2.2rem; margin: 0 0 1rem 0; line-height:1.3">${zhHTML}</div>
                        <div class="def-display">${item.en}</div>
                    </div>
                </div>
            </div>
            </div>
        </div>

        <div class="nav-zone right" data-action="next">
            <div class="nav-arrow">
                <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
            </div>
        </div>
      </div>
    `;
    this.container.innerHTML = html;
  },

  renderQuiz(item) {
    // Determine prompt based on type
    const isTrans = App.state.quizType === 'translate';
    const isDefOnly = !isTrans && App.state.quizDefOnly;

    let prompt, promptLabel, fontStyle, cardStyle, fontFam, maxWidth;

    if (isTrans) {
        prompt = item.en;
        promptLabel = 'Translate to Pinyin';
        fontStyle = 'clamp(1.1rem, 4vw, 1.5rem)';
        cardStyle = 'max-width:500px; height:280px; width:100%;';
        fontFam = "font-family: 'Nunito', sans-serif;";
        maxWidth = '500px';
    } else if (isDefOnly) {
        prompt = item.def;
        promptLabel = 'Type Pinyin';
        fontStyle = 'clamp(1.1rem, 4vw, 1.5rem)';
        cardStyle = 'max-width:500px; height:280px; width:100%;';
        fontFam = "font-family: 'Nunito', sans-serif;";
        maxWidth = '500px';
    } else { // Default vocab quiz
        prompt = Utils.createInteractiveHanzi(item.hanzi, false);
        promptLabel = 'Type Pinyin';
        fontStyle = 'clamp(3rem, 20vw, 5rem)';
        cardStyle = 'max-width:400px; aspect-ratio:1/1; width:100%;';
        fontFam = "";
        maxWidth = '400px';
    }

    // Check if wrapper exists to reuse DOM (smoother animation)
    let wrapper = this.container.querySelector('.quiz-wrapper');
    if (!wrapper) {
        this.container.innerHTML = `
            <div class="quiz-wrapper fade-in">
                <div class="quiz-content" id="quizContent"></div>
            </div>
        `;
        wrapper = this.container.querySelector('.quiz-wrapper');
    }

    // Update Content
    const cardHtml = `
         <div class="card-wrapper fade-in" style="width:100%; display:flex; flex-direction:column; align-items:center; justify-content:center;">
         <div class="card-container" style="${cardStyle} margin-bottom: 30px;">
            <div class="card" id="quizCard" style="transition: transform 0.6s cubic-bezier(0.4, 0.0, 0.2, 1); height:100%; width:100%;">
                <div class="card__face card__face--front">
                    <div class="face-content" style="display:flex; flex-direction:column; justify-content:center; align-items:center; width:100%; height:100%;">
                        <div class="quiz-label" style="margin-bottom:16px; color:var(--text-muted); font-weight:800; text-transform:uppercase; font-size:0.75rem; letter-spacing:1.5px; opacity:0.7;">${promptLabel}</div>
                        <div class="hanzi-display" style="font-size:${fontStyle}; margin:0; ${fontFam} text-align:center; line-height:1.1;">${prompt}</div>
                    </div>
                </div>
                <div class="card__face card__face--back" id="quizCardBack">
                    <!-- Content injected on answer -->
                </div>
            </div>
         </div>
         </div>
         
         <div style="width:100%; max-width:${maxWidth}; display:flex; flex-direction:column; align-items:center;">
            <input type="search" id="userAnswer" class="quiz-input" placeholder="Type answer..." autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
         </div>
    `;

    // Update DOM elements
    const contentEl = document.getElementById('quizContent');
    contentEl.innerHTML = cardHtml;

    // Quiz Logic Binding
    const input = document.getElementById('userAnswer');
    const card = document.getElementById('quizCard');
    const cardBack = document.getElementById('quizCardBack');
    let isProcessing = false;

    const check = () => {
      if (isProcessing) return;
      const val = input.value.trim();
      const target = (isTrans ? item.py : item.pinyin).trim();
      
      const isCorrect = Utils.checkAnswer(val, target);
      
      // Prepare Back Content
      // Use convertTones directly to avoid hardcoded purple color from colorPinyin
      const pinyinText = Utils.convertTones(item.pinyin || item.py);
      const hanzi = Utils.createInteractiveHanzi(item.hanzi || item.zh, false);
      const def = item.def || item.en;
      
      // Soft Pastel Colors
      const themeColor = isCorrect ? '#4ade80' : '#f87171'; // Soft Green / Soft Red
      
      cardBack.innerHTML = `
          <div style="flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; width:100%;">
              <div style="text-align:center; color:${themeColor};">
                  <div style="font-size:1.2rem; margin-bottom:6px; font-weight:700;">${pinyinText}</div>
                  <div style="font-size:3.2rem; font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; margin-bottom:10px; line-height:1.1;">${hanzi}</div>
                  <div style="font-size:1rem; line-height:1.4; display:-webkit-box; -webkit-line-clamp:4; -webkit-box-orient:vertical; overflow:hidden; padding:0 12px; opacity:0.9; font-weight:600; color:var(--text-muted);">${def}</div>
              </div>
          </div>
      `;
      
      // Flip the card
      card.classList.add('flipped');
      
      if(isCorrect) {
         isProcessing = true;
         
         App.state.streak++;
         UI.updateStreak();
         App.saveSettings();
         
         this.celebrate();
         App.speakCurrent();
         
         const delay = App.state.fastNext ? 600 : 2000;
         setTimeout(() => App.next(), delay);
      } else {
         // Shake Animation on input
         input.classList.remove('shake');
         void input.offsetWidth; // Trigger reflow
         input.classList.add('shake');
         App.state.streak = 0;
         UI.updateStreak();
         App.saveSettings();
         
         const key = item.hanzi || item.zh;
         if (!App.state.sessionMistakes.includes(key)) {
             App.state.sessionMistakes.push(key);
         }
         Sound.play('wrong');
         setTimeout(() => input.classList.remove('shake'), 500);
      }
    };

    input.addEventListener('keyup', (e) => { if(e.key === 'Enter') check(); });
    input.focus();
  },

  renderListening(item) {
    const isSentence = !!item.zh;
    const targetText = isSentence ? item.zh : item.hanzi;
    const targetPy = isSentence ? item.py : item.pinyin;
    const displayTarget = Utils.createInteractiveHanzi(targetText, false);

    // 1. Prepare Content based on sub-mode
    let contentHtml = '';
    let options = [];
    
    // --- TONE TEST MODE ---
    if (App.state.listeningToneTest) {
        // Generate distractors with wrong tones
        const distractors = Utils.generateToneDistractors(targetPy);
        while (distractors.length < 3) distractors.push("---");
        options = [targetPy, ...distractors].sort(() => 0.5 - Math.random());
        
        contentHtml = `
            <div style="font-size:4rem; font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; color:var(--text-main); line-height:1;">${displayTarget}</div>
            <div class="listening-options-grid" id="listenOptions"></div>
        `;
    } 
    // --- HARD MODE ---
    else if (App.state.listeningHard) {
        contentHtml = `
            <div class="listening-input-wrapper">
                <input type="search" id="listenInput" class="listening-input" placeholder="Type pinyin..." autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
            </div>
            <div id="listenFeedback" style="min-height:24px; text-align:center;"></div>
            <div id="listenReveal" class="quiz-reveal-box" style="width:100%; border-radius:20px; display:none;"></div>
        `;
    } 
    // --- STANDARD MODE ---
    else {
        // Generate Distractors
        if (isSentence) {
            const pool = DATA.SENTENCES.filter(i => i.zh !== targetText);
            const distractors = pool.sort(() => 0.5 - Math.random()).slice(0, 3);
            options = [item, ...distractors].sort(() => 0.5 - Math.random());
        } else {
            const getLen = (s) => s.replace(/\(.*?\)/g, '').length;
            const targetLen = getLen(targetText);
            let pool = DATA.VOCAB.filter(i => i.hanzi !== targetText);
            let candidates = pool.filter(i => getLen(i.hanzi) === targetLen);
            if (candidates.length < 3 && targetLen > 3) {
                 candidates = pool.filter(i => { const l = getLen(i.hanzi); return l === targetLen || l === 3; });
            }
            if (candidates.length < 3) candidates = pool;
            const distractors = candidates.sort(() => 0.5 - Math.random()).slice(0, 3);
            options = [item, ...distractors].sort(() => 0.5 - Math.random());
        }
        
        contentHtml = `
            <div class="listening-options-grid ${isSentence ? 'single' : ''}" id="listenOptions"></div>
        `;
    }

    // 2. Render or Update Wrapper
    let wrapper = this.container.querySelector('.listening-wrapper');
    const hasHeader = document.getElementById('listeningHeader');
    
    if (!wrapper || !hasHeader) {
        this.container.innerHTML = `
            <div class="listening-wrapper fade-in">
                <div class="listening-card">
                    <div class="listening-header" id="listeningHeader">
                        <div class="listening-audio-btn" id="playAudioBtn">
                            <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 001.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06zM18.584 5.106a.75.75 0 011.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 11-1.06-1.06 8.25 8.25 0 000-11.668.75.75 0 010-1.06z"/><path d="M16.463 8.288a.75.75 0 011.06 0 5.25 5.25 0 010 7.424.75.75 0 01-1.06-1.06 3.75 3.75 0 000-5.304.75.75 0 010-1.06z"/></svg>
                        </div>
                    </div>
                    <div class="listening-content" id="listeningContent"></div>
                </div>
            </div>
        `;
        wrapper = this.container.querySelector('.listening-wrapper');
    }

    // Update Content
    const contentEl = document.getElementById('listeningContent');
    contentEl.innerHTML = contentHtml;

    // 3. Bind Events
    const playBtn = document.getElementById('playAudioBtn');
    const play = () => {
      if (!playBtn) return;
      playBtn.classList.add('playing');
      Utils.speak(targetText, App.state.ttsRate);
      setTimeout(() => playBtn.classList.remove('playing'), 1500);
    };
    if(playBtn) playBtn.onclick = play;
    setTimeout(play, 300);

    // --- HARD MODE LOGIC ---
    if (App.state.listeningHard) {
        const input = document.getElementById('listenInput');
        const feedbackEl = document.getElementById('listenFeedback');
        const revealEl = document.getElementById('listenReveal');
        let isProcessing = false;

        const check = () => {
            if (isProcessing) return;
            const val = input.value.trim();
            const infoHtml = `
                <div class="reveal-row"><span class="reveal-label">Pinyin</span> ${Utils.colorPinyin(targetPy)}</div>
                <div class="reveal-row"><span class="reveal-label">Hanzi</span> <span class="interactive-char" style="font-size:1.4rem;">${Utils.createInteractiveHanzi(targetText, false)}</span></div>
                <div class="reveal-row"><span class="reveal-label">Def</span> ${item.def || item.en}</div>
            `;

            if (Utils.checkAnswer(val, targetPy)) {
                isProcessing = true;
                feedbackEl.innerHTML = '<span class="status-correct">Correct! 🎉</span>';
                revealEl.innerHTML = infoHtml;
                revealEl.className = 'quiz-reveal-box correct'; // Background color handled in CSS
                revealEl.style.display = 'block';
                App.state.streak++;
                UI.updateStreak();
                App.saveSettings();
                UI.celebrate();
                Sound.play('correct');
                const delay = App.state.fastNext ? 600 : 2000;
                setTimeout(() => App.next(), delay);
            } else {
                input.classList.remove('shake');
                void input.offsetWidth;
                input.classList.add('shake');
                App.state.streak = 0;
                UI.updateStreak();
                App.saveSettings();
                if (!App.state.sessionMistakes.includes(targetText)) App.state.sessionMistakes.push(targetText);
                Sound.play('wrong');
                feedbackEl.innerHTML = '<span class="status-wrong">Incorrect</span>';
                revealEl.innerHTML = infoHtml;
                revealEl.className = 'quiz-reveal-box wrong'; // Background color handled in CSS
                revealEl.style.display = 'block';
            }
        };
        input.addEventListener('keydown', (e) => { 
            if(e.key === 'Enter') check();
            if(e.key === 'ArrowUp') {
                e.preventDefault();
                input.value = (isTrans ? item.py : item.pinyin).trim();
            }
        });
        input.focus();
    } 
    // --- OPTIONS LOGIC (Standard & Tone) ---
    else {
        const grid = document.getElementById('listenOptions');
        options.forEach((opt, index) => {
            const btn = document.createElement('div');
            btn.className = 'listening-opt-btn';
            btn.style.animationDelay = `${index * 0.06}s`;
            
            if (App.state.listeningToneTest) {
                // Tone Mode: Button is just the pinyin
                btn.innerHTML = `<div style="font-size:1.4rem; font-weight:600; color:var(--text-main);">${Utils.colorPinyin(opt)}</div>`;
            } else {
                // Standard Mode
                const optText = isSentence ? opt.zh : opt.hanzi;
                const optPy = isSentence ? opt.py : opt.pinyin;
                const optDef = isSentence ? opt.en : opt.def;
                
                let displayHanzi = optText.replace(/\(.*?\)/g, '');
                const hanziHTML = Utils.createInteractiveHanzi(displayHanzi, false);
                
                btn.innerHTML = `
                    <div style="font-size:${isSentence ? '1.2rem' : '2.2rem'}; font-family:'twkai', 'AR PL UKai TW', 'KaiTi', 'BiauKai', 'Noto Serif TC', serif; line-height:1.2;">${hanziHTML}</div>
                    <div class="listening-pinyin">${Utils.colorPinyin(optPy)}</div>
                `;
                btn.dataset.val = optText;
            }

            btn.onclick = () => {
                if (btn.classList.contains('correct') || btn.classList.contains('wrong')) return;
                
                // Reveal pinyin for all
                document.querySelectorAll('.listening-opt-btn').forEach(el => el.classList.add('revealed'));
                
                const isCorrect = App.state.listeningToneTest ? (opt === targetPy) : (opt === item);
                
                if (isCorrect) {
                    if (!grid.querySelector('.wrong')) {
                        App.state.streak++;
                        UI.updateStreak();
                        App.saveSettings();
                    }
                    btn.classList.add('correct');
                    Sound.play('correct');
                    UI.celebrate();
                    const delay = App.state.fastNext ? 600 : 1500;
                    setTimeout(() => App.next(), delay);
                } else {
                    btn.classList.add('wrong');
                    App.state.streak = 0;
                    UI.updateStreak();
                    App.saveSettings();
                    if (!App.state.sessionMistakes.includes(targetText)) App.state.sessionMistakes.push(targetText);
                    Sound.play('wrong');
                    
                    // Highlight correct one
                    if (!App.state.listeningToneTest) {
                        Array.from(grid.children).forEach(child => {
                            if (child.dataset.val === targetText) child.classList.add('correct');
                        });
                    }
                    setTimeout(() => App.next(), 2000);
                }
            };
            grid.appendChild(btn);
        });
    }
  },

  renderBuilder(item) {
    this.container.innerHTML = '';
    // Initialize tokens if new
    if (!App.state.builderTokens.length) {
      // Simple tokenizer: split by characters for now (robust fallback)
      // In a real app, you'd want dictionary matching, but this works for "building"
      const chars = item.zh.split('').filter(c => c.trim() !== '');
      // Create objects to track usage
      App.state.builderTokens = chars.map((c, i) => ({ id: i, char: c }));
      // Shuffle for the bank
      App.state.builderTokens.sort(() => Math.random() - 0.5);
      App.state.builderAnswer = [];
    }

    const html = `
      <div class="builder-container fade-in" style="max-height:100%; overflow-y:auto;">
        <div class="builder-prompt">
          <div style="font-size:0.9rem; text-transform:uppercase; letter-spacing:1px; margin-bottom:8px; color:var(--primary);">Translate this</div>
          ${item.en}
        </div>
        
        <div class="answer-area" id="builderAnswer">
          ${App.state.builderAnswer.length === 0 ? '<span class="placeholder-text" style="color:#ccc; font-size:0.9rem; pointer-events:none;">Tap words below</span>' : ''}
        </div>
        
        <div class="word-bank" id="builderBank"></div>

        <div style="display:flex; justify-content:center; gap:10px; margin-top:20px;">
           <button class="btn-sec" id="clearBtn" style="padding:8px 20px; font-size:0.9rem; border:none;">Clear</button>
           <button class="btn-sec" id="hintBtn" style="padding:8px 20px; font-size:0.9rem; border:none;">Hint</button>
        </div>

        <div style="text-align:center; margin-top:20px; height:24px;" id="builderFeedback"></div>
      </div>
    `;
    this.container.innerHTML = html;

    const bankEl = document.getElementById('builderBank');
    const answerEl = document.getElementById('builderAnswer');
    
    // Clear Button Logic
    document.getElementById('clearBtn').onclick = () => {
        App.state.builderAnswer = [];
        this.renderBuilder(item);
    };

    // Hint Button Logic
    document.getElementById('hintBtn').onclick = () => {
        // Solve the whole sentence
        App.state.builderAnswer = [...App.state.builderTokens].sort((a, b) => a.id - b.id);
        this.renderBuilder(item);
        
        // Trigger success state
        document.getElementById('builderAnswer').classList.add('correct');
        document.querySelector('.mode-stats').classList.add('show');
        Sound.play('correct');
        this.celebrate();
        
        const hintBtn = document.getElementById('hintBtn');
        hintBtn.textContent = 'Next';
        hintBtn.classList.replace('btn-sec', 'btn-main');
        hintBtn.onclick = () => {
           const s = document.querySelector('.mode-stats'); 
           if(s) s.classList.add('hiding');
           setTimeout(() => App.next(), 300);
        };
    };

    // Helper to check answer
    const checkAnswer = () => {
        const currentStr = App.state.builderAnswer.map(t => t.char).join('');
        if (currentStr.length > 0 && currentStr.length === item.zh.length) {
           if (currentStr === item.zh) {
             answerEl.classList.add('correct');
             document.getElementById('builderFeedback').innerHTML = '<span class="status-correct">Perfect!</span>';
             document.querySelector('.mode-stats').classList.add('show');
             Sound.play('correct');
             this.celebrate();
             
             const hintBtn = document.getElementById('hintBtn');
             hintBtn.textContent = 'Next';
             hintBtn.classList.replace('btn-sec', 'btn-main');
             hintBtn.onclick = () => {
                const s = document.querySelector('.mode-stats'); 
                if(s) s.classList.add('hiding');
                setTimeout(() => App.next(), 300);
             };
           } else {
             answerEl.classList.add('wrong');
             Sound.play('wrong');
             setTimeout(() => answerEl.classList.remove('wrong'), 500);
           }
        }
    };

    // Render Bank
    App.state.builderTokens.forEach(token => {
      const chip = document.createElement('div');
      chip.className = 'word-chip';
      chip.textContent = token.char;
      chip.dataset.id = token.id;
      
      if (App.state.builderAnswer.some(t => t.id === token.id)) {
          chip.classList.add('used');
      }
      
      chip.onclick = () => {
        Sound.play('click');
        
        // Remove placeholder
        const ph = answerEl.querySelector('.placeholder-text');
        if (ph) ph.remove();

        // Add to state
        App.state.builderAnswer.push(token);
        
        // Hide in bank (Auto arrange)
        chip.classList.add('used');
        
        // Add to answer area
        const ansChip = document.createElement('div');
        ansChip.className = 'word-chip in-answer';
        ansChip.textContent = token.char;
        
        ansChip.onclick = () => {
           Sound.play('click');
           // Remove from state
           const idx = App.state.builderAnswer.findIndex(t => t.id === token.id);
           if (idx > -1) App.state.builderAnswer.splice(idx, 1);
           
           // Remove from DOM
           ansChip.remove();
           
           // Show in bank
           const bankChip = bankEl.querySelector(`.word-chip[data-id="${token.id}"]`);
           if(bankChip) bankChip.classList.remove('used');
           
           if (App.state.builderAnswer.length === 0) {
               answerEl.innerHTML = '<span class="placeholder-text" style="color:#ccc; font-size:0.9rem; pointer-events:none;">Tap words below</span>';
           }
        };
        
        answerEl.appendChild(ansChip);
        checkAnswer();
      };
      bankEl.appendChild(chip);
    });
    
    // Re-populate answer area if state exists
    if (App.state.builderAnswer.length > 0) {
         App.state.builderAnswer.forEach(token => {
             const ansChip = document.createElement('div');
             ansChip.className = 'word-chip in-answer';
             ansChip.textContent = token.char;
             ansChip.onclick = () => {
               Sound.play('click');
               const idx = App.state.builderAnswer.findIndex(t => t.id === token.id);
               if (idx > -1) App.state.builderAnswer.splice(idx, 1);
               ansChip.remove();
               
               const bankChip = bankEl.querySelector(`.word-chip[data-id="${token.id}"]`);
               if(bankChip) bankChip.classList.remove('used');

               if (App.state.builderAnswer.length === 0) {
                   answerEl.innerHTML = '<span class="placeholder-text" style="color:#ccc; font-size:0.9rem; pointer-events:none;">Tap words below</span>';
               }
             };
             answerEl.appendChild(ansChip);
         });
    }
  },

  renderList() {
    // Only build structure if not already there
    if (!document.getElementById('listContent')) {
        const html = `
          <div class="list-view fade-in" style="flex:1; width:100%; max-width:600px; display:flex; flex-direction:column; overflow:hidden; margin-bottom:20px;">
            <div style="padding:20px 20px 0 20px; display:flex; gap:10px; align-items:center;">
                <input type="text" id="listSearch" class="search-bar" placeholder="Search Hanzi, Pinyin or English..." style="flex:1; border:none;">
                <button id="exportCsvBtn" class="btn-sec" style="height:42px; width:42px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:12px; border:none;" title="Download CSV">
                    <svg viewBox="0 0 24 24" style="width:24px;height:24px;fill:currentColor;"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>
                </button>
                <button id="printListBtn" class="btn-sec" style="height:42px; width:42px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:12px; border:none;" title="Print List">
                    <svg viewBox="0 0 24 24" style="width:24px;height:24px;fill:currentColor;"><path d="M19 8h-1V3H6v5H5c-1.66 0-3 1.34-3 3v6h4v4h12v-4h4v-6c0-1.66-1.34-3-3-3zM8 5h8v3H8V5zm8 12v2H8v-2h8zm2-2v-2H6v2H4v-4c0-.55.45-1 1-1h14c.55 0 1 .45 1 1v4h-2z"/><circle cx="18" cy="11.5" r="1"/></svg>
                </button>
            </div>
            <div class="list-content" id="listContent" style="flex:1; overflow-y:auto; position:relative; margin-top:10px;">
                <div id="listSpacer" style="position:absolute; top:0; left:0; right:0; pointer-events:none;"></div>
                <div id="listItemsContainer" style="position:absolute; top:0; left:0; right:0; padding: 0 20px;"></div>
            </div>
          </div>
        `;
        this.container.innerHTML = html;
        
        // Debounce Search
        let debounceTimer;
        document.getElementById('listSearch').addEventListener('input', (e) => {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
              const term = Utils.normalizeSearch(e.target.value);
              const filtered = App.state.activeList.filter(i => i.searchKey && i.searchKey.includes(term));
              this.populateList(filtered);
          }, 300);
        });

        // Virtual Scroll Listener
        document.getElementById('listContent').addEventListener('scroll', () => {
            this.updateVirtualList();
        });

        document.getElementById('printListBtn').addEventListener('click', () => {
            App.printList();
        });
        document.getElementById('exportCsvBtn').addEventListener('click', () => {
            App.exportCSV();
        });
    }
    
    this.populateList(App.state.activeList);
  },

  populateList(items) {
    this.currentListItems = items;
    const container = document.getElementById('listContent');
    if (container) container.scrollTop = 0;
    this.updateVirtualList();
  },

  updateVirtualList() {
    const container = document.getElementById('listContent');
    const spacer = document.getElementById('listSpacer');
    const itemsContainer = document.getElementById('listItemsContainer');
    const items = this.currentListItems;
    
    if (!container || !itemsContainer || !items) return;

    const itemHeight = 110; // Matches CSS
    const scrollTop = container.scrollTop;
    const containerHeight = container.clientHeight;

    // Set total height so scrollbar works
    spacer.style.height = `${items.length * itemHeight}px`;

    // Calculate visible range
    let start = Math.floor(scrollTop / itemHeight) - 3;
    let end = Math.ceil((scrollTop + containerHeight) / itemHeight) + 3;
    
    start = Math.max(0, start);
    end = Math.min(items.length, end);

    // Position the container of visible items
    itemsContainer.style.transform = `translateY(${start * itemHeight}px)`;

    const pinyinStyle = App.state.noPinyin ? 'display:none' : '';
    const visibleItems = items.slice(start, end);

    itemsContainer.innerHTML = visibleItems.map(item => {
        const hz = item.hanzi || item.zh;
        const py = item.pinyin || item.py;
        const en = item.def || item.en;
        const isSentence = !!item.zh;
        const hzHTML = Utils.createInteractiveHanzi(hz);

        return `
            <div class="list-item" style="animation:none; opacity:1; border-bottom: 1px solid rgba(0,0,0,0.03);">
                ${isSentence ? `
                    <div class="list-info">
                        <div style="font-size:1.6rem; font-weight:400; color:var(--text-main); margin-bottom:4px;">${hzHTML}</div>
                        <div class="list-pinyin" style="font-size:1rem; ${pinyinStyle}">${Utils.colorPinyin(py)}</div>
                        <div class="list-def" style="font-size:0.9rem;">${en}</div>
                    </div>
                ` : `
                    <div class="list-hanzi">${hzHTML}</div>
                    <div class="list-info">
                        <div class="list-pinyin" style="${pinyinStyle}">${Utils.colorPinyin(py)}</div>
                        <div class="list-def">${en}</div>
                    </div>
                `}
            </div>
        `;
    }).join('');
  },

  renderChatPopup() {
    const container = document.getElementById('chatPopupContent');
    container.innerHTML = '';
    
    const hasKey = !!App.state.apiKey;
    
    if (!hasKey) {
        container.innerHTML = `
            <div class="fade-in" style="text-align:center; padding:20px; max-width:400px; margin:0 auto;">
                <div style="font-size:3rem; margin-bottom:10px;">🤖</div>
                <h2 style="color:var(--text-main);">AI Tutor</h2>
                <p style="color:var(--text-muted); margin-bottom:20px;">To use the AI chat, you need a free Google Gemini API Key.</p>
                <button class="btn-main" onclick="document.getElementById('settingsBtn').click()">Open Settings to Add Key</button>
                <p style="font-size:0.8rem; color:var(--text-muted); margin-top:20px;">
                    <a href="https://aistudio.google.com/app/apikey" target="_blank" style="color:var(--primary);">Get a free key here</a>
                </p>
            </div>
        `;
        return;
    }

    const html = `
      <div class="chat-container-popup fade-in">
        <div class="chat-messages" id="chatMessages">
           <div class="chat-bubble model">Hello! I am your Mandarin tutor. How can I help you today?</div>
        </div>
        <div class="chat-input-area" style="border:none;">
           <input type="text" id="chatInput" class="chat-input" placeholder="Type a message..." autocomplete="off">
           <button id="chatSendBtn" class="chat-send">Send</button>
        </div>
      </div>
    `;
    container.innerHTML = html;

    const messagesContainer = document.getElementById('chatMessages');
    const input = document.getElementById('chatInput');
    const sendBtn = document.getElementById('chatSendBtn');

    // Restore history
    if (App.state.chatHistory.length > 0) {
        messagesContainer.innerHTML = ''; // Clear default greeting
        App.state.chatHistory.forEach(msg => {
            const bubble = document.createElement('div');
            bubble.className = `chat-bubble ${msg.role}`;
            bubble.textContent = msg.text;
            messagesContainer.appendChild(bubble);
        });
    }

    const scrollToBottom = () => {
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
    };
    scrollToBottom();

    const sendMessage = async () => {
        const text = input.value.trim();
        if (!text) return;

        // Add User Message
        App.state.chatHistory.push({ role: 'user', text });
        const userBubble = document.createElement('div');
        userBubble.className = 'chat-bubble user';
        userBubble.textContent = text;
        messagesContainer.appendChild(userBubble);
        input.value = '';
        scrollToBottom();

        // Loading State
        const loadingBubble = document.createElement('div');
        loadingBubble.className = 'chat-bubble model';
        loadingBubble.textContent = '...';
        messagesContainer.appendChild(loadingBubble);
        scrollToBottom();

        try {
            const response = await Utils.callGeminiAPI(text, App.state.chatHistory);
            loadingBubble.remove();
            
            App.state.chatHistory.push({ role: 'model', text: response });
            const modelBubble = document.createElement('div');
            modelBubble.className = 'chat-bubble model';
            modelBubble.textContent = response;
            messagesContainer.appendChild(modelBubble);
            scrollToBottom();
        } catch (err) {
            loadingBubble.textContent = 'Error: ' + err.message;
            loadingBubble.style.color = '#ef4444';
        }
    };

    sendBtn.onclick = sendMessage;
    input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') sendMessage();
    });
  },

  renderWriting(item) {
    this.container.innerHTML = '';
    const char = item.hanzi.replace(/\(.*?\)/g, ''); // Extract base character
    const pinyinStyle = App.state.noPinyin ? 'display:none' : '';
    
    // Context logic: Check if this char comes from a multi-char word
    const parentWord = item.__parent;
    const showContext = parentWord && parentWord !== item.hanzi;

    const html = `
      <div class="writing-wrapper fade-in" style="height:100%; width:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; padding: 20px; box-sizing: border-box;">
        
        <!-- Header -->
        <div style="text-align:center; margin-bottom:24px; width:100%;">
            <div style="font-size:1.1rem; color:var(--text-muted); margin-bottom:8px; font-weight:600; line-height:1.3; padding:0 10px;">${item.def}</div>
            <div style="font-size:2.5rem; font-weight:800; color:var(--primary); line-height:1.2; ${pinyinStyle}">${Utils.colorPinyin(item.pinyin)}</div>
            ${showContext ? `<div style="font-size:0.9rem; color:var(--text-muted); margin-top:6px;">from ${Utils.createInteractiveHanzi(parentWord)}</div>` : ''}
        </div>

        <!-- Canvas Card -->
        <div style="position:relative; margin-bottom:30px; background:white; padding:4px; border-radius:32px; box-shadow:0 20px 40px -10px rgba(255, 158, 181, 0.3);">
            <div id="writingTarget" style="border-radius:28px; overflow:hidden; cursor:crosshair; touch-action:none;"></div>
            <div id="writingMessage" style="position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); color:var(--text-muted); pointer-events:none; font-weight:600;">Loading...</div>
        </div>

        <!-- Controls -->
        <div class="writing-controls" style="display:flex; gap:12px; width:100%; max-width:340px;">
            <button class="btn-sec" id="writingAnimateBtn" style="flex:1; height:auto; padding:12px; border-radius:20px; display:flex; flex-direction:column; align-items:center; gap:6px;">
                <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                <span style="font-size:0.75rem; font-weight:700;">Watch</span>
            </button>
            
            <button class="btn-sec" id="writingOutlineToggle" style="flex:1; height:auto; padding:12px; border-radius:20px; display:flex; flex-direction:column; align-items:center; gap:6px; ${App.state.writingShowOutline ? 'background:var(--primary-soft); color:var(--primary); border:1px solid var(--primary);' : ''}">
                <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
                <span style="font-size:0.75rem; font-weight:700;">Guide</span>
            </button>
            
            <button class="btn-sec" id="writingResetBtn" style="flex:1; height:auto; padding:12px; border-radius:20px; display:flex; flex-direction:column; align-items:center; gap:6px;">
                <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
                <span style="font-size:0.75rem; font-weight:700;">Retry</span>
            </button>
        </div>
        
        <!-- Next Button (Hidden initially) -->
        <button id="writingNextBtn" class="btn-main" style="margin-top:24px; padding:14px 40px; width:100%; max-width:200px; display:none; animation: slideUpFade 0.3s ease;">
            Next Word
        </button>

      </div>
    `;
    this.container.innerHTML = html;

    // Disable buttons until writer is ready to prevent race conditions
    const animateBtn = document.getElementById('writingAnimateBtn');
    const resetBtn = document.getElementById('writingResetBtn');
    const outlineToggle = document.getElementById('writingOutlineToggle');
    const nextBtn = document.getElementById('writingNextBtn');

    [animateBtn, resetBtn, outlineToggle].forEach(b => b.disabled = true);

    // HanziWriter Logic
    if (typeof HanziWriter === 'undefined') {
        document.getElementById('writingMessage').textContent = 'Library not loaded.';
        return;
    }

    // Determine size based on viewport
    const size = Math.min(window.innerWidth - 60, 320);

    const writer = HanziWriter.create('writingTarget', char, {
        width: size,
        height: size,
        padding: 20,
        showOutline: App.state.writingShowOutline,
        outlineColor: '#e2e8f0',
        strokeAnimationSpeed: 1,
        delayBetweenStrokes: 100,
        strokeColor: '#ff9eb5', // --primary
        highlightColor: '#ff85a2', // --primary-dark
        drawingWidth: 25,
        drawingFadeDuration: 400, // Smoother fade-out for your stroke
        showCharacter: false, // Start with it hidden
        onLoadCharDataSuccess: () => {
            document.getElementById('writingMessage').style.display = 'none';
            [animateBtn, resetBtn, outlineToggle].forEach(b => b.disabled = false);
            startQuiz();
        },
        onLoadCharDataError: (err) => {
            document.getElementById('writingMessage').textContent = 'Character not found.';
            document.getElementById('writingMessage').style.color = '#ef4444';
        },
        onCorrectStroke: () => {
            Sound.play('click');
        },
        onMistake: () => {
            Sound.play('wrong');
            const target = document.getElementById('writingTarget');
            target.classList.remove('shake');
            void target.offsetWidth;
            target.classList.add('shake');
            setTimeout(() => target.classList.remove('shake'), 400);
        }
    });

    const startQuiz = () => {
        writer.quiz({
            leniency: 2.0,
            onComplete: () => {
                Sound.play('correct');
                this.celebrate();
                nextBtn.style.display = 'block';
                // Auto advance if fastNext is on
                if (App.state.fastNext) {
                    setTimeout(() => App.next(), 1000);
                }
            }
        });
    };

    // Bind buttons
    animateBtn.onclick = () => writer.animateCharacter();
    
    resetBtn.onclick = () => {
        writer.quiz({}); // Reset quiz
        nextBtn.style.display = 'none';
    };
    
    outlineToggle.onclick = () => {
        App.state.writingShowOutline = !App.state.writingShowOutline;
        App.saveSettings();
        
        if (App.state.writingShowOutline) {
            writer.showOutline();
            outlineToggle.style.background = 'var(--primary-soft)';
            outlineToggle.style.color = 'var(--primary)';
        } else {
            writer.hideOutline();
            outlineToggle.style.background = 'white';
            outlineToggle.style.color = 'var(--text-main)';
        }
    };
    
    nextBtn.onclick = () => App.next();
  },

  celebrate() {
    const colors = ['#ec4899', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];
    for(let i=0; i<30; i++) {
      const el = document.createElement('div');
      el.className = 'confetti';
      el.style.left = Math.random() * 100 + 'vw';
      el.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
      el.style.animationDuration = (Math.random() * 2 + 1.5) + 's';
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 4000);
    }
  },

  updateLessonBadge() {
    const badge = document.getElementById('lessonBadge');
    if (!badge) return;
    
    const book = App.state.bookFilter;
    const filters = App.state.lessonFilter;
    const lessonText = filters.includes('All') ? 'All' : filters.map(l => `L${l}`).join(', ');
    
    badge.textContent = `Book ${book} ${lessonText}`;
    badge.style.backgroundColor = Utils.getBookBg(book);
    badge.style.color = Utils.getBookColor(book);
    badge.style.transition = 'background-color 0.3s, color 0.3s';
  },

  renderSummary() {
    this.container.innerHTML = '';
    const sessionMistakes = App.state.sessionMistakes || [];
    const hasMistakes = sessionMistakes.length > 0;
    
    const html = `
      <div class="fade-in" style="text-align:center; padding:20px;">
        <div style="font-size:4rem; margin-bottom:10px;">🎉</div>
        <h2 style="color:var(--text-main); margin-bottom:10px;">Lesson Complete!</h2>
        <p style="color:var(--text-muted); margin-bottom:30px;">You've practiced all words in this session.</p>
        
        <div style="display:flex; flex-direction:column; gap:15px; width:100%; max-width:280px; margin:0 auto;">
            ${hasMistakes ? `
            <button class="btn-main" id="reviewSessionBtn" style="background:#ec4899; border:none;">
                Review Session Mistakes (${sessionMistakes.length})
            </button>` : ''}
            
            <button class="btn-sec" id="restartBtn" style="border:none;">Restart Lesson</button>
            <button class="btn-sec" id="homeBtn" style="border:none;">Back to Study</button>
        </div>
      </div>
    `;
    this.container.innerHTML = html;
    
    document.getElementById('restartBtn').onclick = () => {
        // Reset to full lesson content based on current filter
        App.updateActiveList(); 
        UI.render();
    };
    
    document.getElementById('homeBtn').onclick = () => {
        App.setMode('study');
    };
    
    if (hasMistakes) {
        document.getElementById('reviewSessionBtn').onclick = () => {
            // Filter active list to only include the mistakes from this session
            const mistakeItems = App.state.activeList.filter(i => sessionMistakes.includes(i.hanzi || i.zh));
            
            App.state.activeList = mistakeItems;
            App.state.sessionMistakes = []; // Clear so we don't loop forever
            App.state.currentIndex = 0;
            App.state.isFinished = false;
            if (App.state.shuffle) App.state.activeList.sort(() => Math.random() - 0.5);
            UI.render();
        };
    }
  }
};

/**
 * =========================================
 * 3. UTILITIES
 * =========================================
 */ 
const Utils = {
  // Pinyin Coloring Palette
  colors: ['#ec4899', '#8b5cf6'],
  
  getBookColor(bookId) {
    switch(String(bookId)) {
        case '2': return '#fb923c'; // Soft Orange
        case '3': return '#fa6060'; // Soft Red
        case '4': return '#6eaa73'; // Soft Green
        default: return '#6ea1c6'; // Soft Sky Blue
    }
  },

  getBookBg(bookId) {
    switch(String(bookId)) {
        case '2': return '#ffedd5'; // Orange-100
        case '3': return '#ffcec8'; // Red-200
        case '4': return '#dcfce7'; // Green-100
        default: return '#e0f2fe'; // Sky-100
    }
  },

  normalizeSearch(str) {
    if (!str) return '';
    return String(str).toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[()\s]/g, '');
  },

  createBreakdown(text) {
    // This function makes characters inside a breakdown string interactive.
    if (!text) return '';
    const componentRegex = /([\p{Script=Han}]+)(\s*\([^)]+\))?/gu;
    return text.replace(componentRegex, (match, char, desc) => {
      const description = desc || '';
      return `<span class="interactive-char" data-action="show-char-details" data-char="${char}">${char}</span>${description}`;
    });
  },
  
  createInteractiveHanzi(text, colorize = true, highlightSource = null) {
    // This function makes ALL characters in a string interactive.
    if(!text) return '';
    const parts = text.match(/(\(.*?\)|（.*?）|.)/g) || [];
    const allowColor = colorize && !(window.App && App.state.noHanziColor);
    const separate = window.App && App.state.separateMode !== 'off' && parts.length > 1;

    const highlightIndices = new Set();
    if (highlightSource) {
        const terms = (Array.isArray(highlightSource) ? highlightSource : [highlightSource])
            .flatMap(s => String(s).split(/[\/，,]/))
            .map(t => t.replace(/[（(].*?[）)]/g, '').trim())
            .filter(t => t);

        terms.forEach(term => {
            if (!term) return;
            let pos = 0;
            while ((pos = text.indexOf(term, pos)) !== -1) {
                let currentLen = 0;
                for (let i = 0; i < parts.length; i++) {
                    const partLen = parts[i].length;
                    const partStart = currentLen;
                    const partEnd = currentLen + partLen;
                    
                    // Check overlap
                    if (partEnd > pos && partStart < pos + term.length) {
                        highlightIndices.add(i);
                    }
                    currentLen += partLen;
                }
                pos += 1;
            }
        });
    }

    return parts.map((c, i) => {
       const color = allowColor ? this.colors[i % this.colors.length] : 'inherit';
       const cls = `interactive-char${separate ? ' separated' : ''}`;
       
       let style = `color:${color};`;
       if (highlightIndices.has(i)) {
           // Soft Red Text Highlight
           style = `color: #a2a2fd; font-weight: bold;`;
       }

       return `<span class="${cls}" data-action="show-char-details" data-char="${c}" style="${style}">${c}</span>`;
    }).join('');
  },

  colorPinyin(text) {
    if(!text) return '';
    // Convert numbered pinyin (e.g. "ni3") to tone marks (e.g. "nǐ")
    const converted = this.convertTones(text);
    return `<span style="color:#a78bfa">${converted}</span>`;
  },

  convertTones(text) {
    const map = { 'a': 'āáǎà', 'e': 'ēéěè', 'i': 'īíǐì', 'o': 'ōóǒò', 'u': 'ūúǔù', 'v': 'ǖǘǚǜ', 'ü': 'ǖǘǚǜ' };
    // Regex matches syllables ending in 1-5
    return text.replace(/([a-z:üv]+)([1-5])/gi, (match, syl, num) => {
      const tone = parseInt(num) - 1;
      if (tone >= 4) return syl; // Tone 5 (neutral) -> no mark
      
      // Priority: a, e, then o in "ou", else last vowel
      if (syl.includes('a')) return syl.replace('a', map['a'][tone]);
      if (syl.includes('e')) return syl.replace('e', map['e'][tone]);
      if (syl.includes('ou')) return syl.replace('o', map['o'][tone]);
      
      // Last vowel fallback
      for (let i = syl.length - 1; i >= 0; i--) {
        if (map[syl[i]]) return syl.substring(0, i) + map[syl[i]][tone] + syl.substring(i + 1);
      }
      return syl;
    });
  },

  colorHanzi(text) {
    return this.createInteractiveHanzi(text, true);
  },

  async copyToClipboard(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const success = document.execCommand('copy');
        document.body.removeChild(ta);
        success ? resolve() : reject(new Error('execCommand failed'));
      } catch (err) {
        reject(err);
      }
    });
  },

  speak(text, rate, audioFile) {
    window.speechSynthesis.cancel();
    
    if (audioFile) {
      const audio = new Audio(`audio/${audioFile}`);
      audio.playbackRate = rate * 2; // Adjusting rate for pre-recorded audio
      audio.play().catch(err => {
        console.warn("Audio file failed, falling back to TTS", err);
        this.speakTTS(text, rate);
      });
    } else {
      this.speakTTS(text, rate);
    }
  },

  speakTTS(text, rate) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-TW';
      u.rate = rate;
  
      // Attempt to use a Google system voice if available (Chrome/Android)
      const voices = window.speechSynthesis.getVoices();
      const googleVoice = voices.find(v => v.name.includes('Google') && v.lang.includes('zh-TW'));
      if (googleVoice) u.voice = googleVoice;
  
      window.speechSynthesis.speak(u);
  },

  normalizeQuizInput(str) {
    if (!str) return '';
    return str.toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // Remove tone marks
      .replace(/ü/g, 'u').replace(/v/g, 'u') // Normalize u/v/ü
      .replace(/[0-9]/g, '') // Ignore numbered tones
      .replace(/[^a-z0-9]/g, ''); // Remove punctuation/spaces
  },

  checkAnswer(input, target) {
    if (!input || !target) return false;
    const normInput = this.normalizeQuizInput(input);
    
    // Handle multiple options and parenthetical variants
    const options = target.split(/[\/;|]/).map(t => t.trim()).filter(Boolean);
    const variations = new Set();
    
    options.forEach(opt => {
      variations.add(this.normalizeQuizInput(opt)); // Full
      variations.add(this.normalizeQuizInput(opt.replace(/\([^)]+\)/g, ''))); // Without parens content
      variations.add(this.normalizeQuizInput(opt.replace(/[()]/g, ''))); // With parens content
    });

    return variations.has(normInput);
  },

  expandVocabToChars(items, { includeSingles = true } = {}) {
    const expanded = [];
    const seen = new Set();

    items.forEach(item => {
      const hanzi = (item.hanzi || '').replace(/\s+/g, '');
      const base = hanzi.replace(/[（(].*?[）)]/g, '').replace(/[^\u4e00-\u9fa5]/g, '');
      const chars = [...base];

      if (chars.length <= 1) {
        if (includeSingles) {
            if (base && !seen.has(base)) {
                expanded.push(item);
                seen.add(base);
            }
        }
        return;
      }

      // Try to split pinyin by space, otherwise treat as one block
      let pinyinParts = (item.pinyin || '').trim().split(/\s+/).filter(Boolean);
      
      // If pinyin has no spaces (new format), we try to match by character count
      const useCharLookup = pinyinParts.length !== chars.length;

      chars.forEach((char, idx) => {
        if (seen.has(char)) return;

        // Priority: Split parts (if count matches), then individual Char data, then full word pinyin
        const py = (!useCharLookup ? pinyinParts[idx] : null)
          || (DATA.CHARS && DATA.CHARS[char]?.pinyin)
          || item.pinyin 
          || '';
        const def = (DATA.CHARS && DATA.CHARS[char]?.def)
          || (DATA.FALLBACK_DEFS && DATA.FALLBACK_DEFS[char]?.d)
          || item.def;
        const hook = (DATA.CHARS && DATA.CHARS[char]?.hook) || '';

        const charItem = {
          ...item,
          hanzi: char,
          pinyin: py,
          def,
          hook,
          __parent: item.hanzi,
          id: `${item.id}-char-${idx}`
        };
        charItem.searchKey = this.normalizeSearch(`${char}${py}${def}`);
        expanded.push(charItem);
        seen.add(char);
      });
    });
    return expanded;
  },

  generateToneDistractors(correctPinyin) {
    const groups = {
        'a': 'āáǎàa', 'e': 'ēéěèe', 'i': 'īíǐìi', 'o': 'ōóǒòo', 'u': 'ūúǔùu', 'ü': 'ǖǘǚǜü', 'v': 'ǖǘǚǜü'
    };
    
    // Map character to its base vowel and tone index (0-3 for tones, 4 for neutral)
    const charToTone = {};
    Object.keys(groups).forEach(base => {
        const chars = groups[base];
        for(let i=0; i<chars.length; i++) {
            charToTone[chars[i]] = { base, tone: i };
        }
    });

    const distractors = new Set();
    let attempts = 0;
    const syllables = correctPinyin.split(/\s+/);
    
    // Helper to find which character in the syllable carries the tone (or should carry it)
    const getTargetVowel = (syl) => {
        // 1. Look for existing tone mark (indices 0-3)
        for (let i = 0; i < syl.length; i++) {
            const info = charToTone[syl[i]];
            if (info && info.tone < 4) {
                return { index: i, base: info.base, currentTone: info.tone };
            }
        }
        // 2. If neutral, find the main vowel to modify
        // Priority: a > e > o > last vowel
        const priorities = ['a', 'e', 'o'];
        for (const v of priorities) {
            const idx = syl.indexOf(v);
            if (idx > -1) return { index: idx, base: v, currentTone: 4 };
        }
        // Fallback: last vowel (i, u, ü, v)
        for (let i = syl.length - 1; i >= 0; i--) {
            const c = syl[i];
            if ('iuvü'.includes(c)) {
                const base = (c === 'v' || c === 'ü') ? 'ü' : c;
                return { index: i, base, currentTone: 4 };
            }
        }
        return null;
    };

    while (distractors.size < 3 && attempts < 100) {
        attempts++;
        
        const newSyllables = syllables.map(syl => {
            // For multi-syllable words, randomize whether we change this specific syllable
            if (syllables.length > 1 && Math.random() > 0.5) return syl;

            const target = getTargetVowel(syl);
            if (!target) return syl;

            // Pick a different tone
            const possibleTones = [0, 1, 2, 3, 4].filter(t => t !== target.currentTone);
            const newTone = possibleTones[Math.floor(Math.random() * possibleTones.length)];
            const newChar = groups[target.base][newTone];
            
            return syl.substring(0, target.index) + newChar + syl.substring(target.index + 1);
        });

        const candidate = newSyllables.join(' ');
        if (candidate !== correctPinyin) {
            distractors.add(candidate);
        }
    }
    return Array.from(distractors);
  },

  async callGeminiAPI(userMessage, history = null, systemInstruction = null) {
    const API_KEY = App.state.apiKey;
    if (!API_KEY) throw new Error("No API Key provided. Please check Settings.");

    // Use 'gemini-1.5-flash' which is the standard model name
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}`;
    
    const defaultSystemPrompt = "You are a helpful, friendly, and concise Mandarin Chinese tutor. You help the user practice Chinese, correct their grammar, and explain vocabulary. If the user speaks English, reply in English with Chinese examples. If they speak Chinese, reply in simple Chinese.";
    
    const finalSystemPrompt = systemInstruction !== null ? systemInstruction : defaultSystemPrompt;
    
    let contents = [];
    
    if (history && history.length > 0) {
        let slice = history.slice(-10);
        // Ensure history starts with a user message for API validity
        if (slice.length > 0 && slice[0].role === 'model') {
            slice = slice.slice(1);
        }
        contents = slice.map(msg => ({
            role: msg.role === 'user' ? 'user' : 'model',
            parts: [{ text: msg.text }]
        }));
    } else {
        contents = [{
            role: 'user',
            parts: [{ text: userMessage }]
        }];
    }

    const payload = {
        contents: contents
    };
    
    if (finalSystemPrompt) {
        payload.systemInstruction = {
            parts: [{ text: finalSystemPrompt }]
        };
    }

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error?.message || `API Error: ${response.status}`);
        }

        const data = await response.json();
        return data.candidates[0].content.parts[0].text;
    } catch (e) {
        console.error("Gemini API Error:", e);
        throw e;
    }
  }
};

/**
 * =========================================
 * 4. SOUND ENGINE
 * =========================================
 */
const Sound = {
  ctx: null,
  init() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    }
  },
  play(type) {
    if (!this.ctx) this.init();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    
    const now = this.ctx.currentTime;
    
    if (type === 'correct') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(500, now);
      osc.frequency.exponentialRampToValueAtTime(1000, now + 0.1);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.3);
      osc.start(now);
      osc.stop(now + 0.3);
    } else if (type === 'wrong') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.linearRampToValueAtTime(100, now + 0.3);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.linearRampToValueAtTime(0.01, now + 0.3);
      osc.start(now);
      osc.stop(now + 0.3);
    } else if (type === 'click') {
       osc.type = 'triangle';
       osc.frequency.setValueAtTime(800, now);
       gain.gain.setValueAtTime(0.05, now);
       gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
       osc.start(now);
       osc.stop(now + 0.05);
    }
  }
};

// Assign App to window
window.App = App;

// Initialize App (Wait for DOM)
const startApp = async () => {
    try {
        await App.init();
    } catch (e) {
        console.error("App Init Failed:", e);
        const c = document.getElementById('mainContainer');
        if(c) c.innerHTML = `<div style="padding:20px;text-align:center">App failed to load.<br><button onclick="localStorage.clear();location.reload()" style="margin-top:10px;padding:10px 20px;background:#ef4444;color:white;border:none;border-radius:8px;">Reset Everything</button></div>`;
    }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  startApp();
}
