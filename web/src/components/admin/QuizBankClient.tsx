'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import type { AdminQuizQuestionsResponse, QuizQuestionRecord, QuizQuestionStatus } from '@/lib/types';

const LETTERS = ['A', 'B', 'C', 'D'] as const;

const IMPORT_EXAMPLE = `[
  {
    "theme": "Culture générale",
    "question": "Quelle planète est surnommée la planète rouge ?",
    "choices": ["Vénus", "Mars", "Jupiter", "Saturne"],
    "correct_index": 1
  }
]`;

interface QuestionFormState {
  id: number | null;
  theme: string;
  question: string;
  choices: [string, string, string, string];
  correct_index: number;
  statut: QuizQuestionStatus;
}

const EMPTY_FORM: QuestionFormState = {
  id: null,
  theme: '',
  question: '',
  choices: ['', '', '', ''],
  correct_index: 0,
  statut: 'en_stock',
};

export function QuizBankClient({ initial }: { initial: AdminQuizQuestionsResponse }) {
  const router = useRouter();
  const [questions, setQuestions] = useState<QuizQuestionRecord[]>(initial.questions);
  const [filterTheme, setFilterTheme] = useState<string>('all');
  const [filterStatut, setFilterStatut] = useState<string>('all');
  const [form, setForm] = useState<QuestionFormState>(EMPTY_FORM);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const isConcepteur = initial.role === 'concepteur';

  const availableThemes = useMemo(() => {
    const set = new Set<string>();
    for (const t of initial.summary.themes) set.add(t.theme);
    for (const q of questions) set.add(q.theme);
    return [...set].sort((a, b) => a.localeCompare(b, 'fr'));
  }, [initial.summary.themes, questions]);

  const filteredQuestions = useMemo(() => (
    questions.filter(q => {
      if (filterTheme !== 'all' && q.theme !== filterTheme) return false;
      if (filterStatut !== 'all' && q.statut !== filterStatut) return false;
      return true;
    })
  ), [questions, filterTheme, filterStatut]);

  function startEdit(q: QuizQuestionRecord) {
    setForm({
      id: q.id,
      theme: q.theme,
      question: q.question,
      choices: [q.choices[0], q.choices[1], q.choices[2], q.choices[3]],
      correct_index: q.correct_index,
      statut: q.statut,
    });
    setFeedback(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function resetForm() {
    setForm(EMPTY_FORM);
  }

  async function handleSubmitQuestion(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);
    const payload = {
      theme: form.theme,
      question: form.question,
      choices: form.choices,
      correct_index: form.correct_index,
      statut: form.statut,
    };

    try {
      const isEdit = form.id !== null;
      const url = isEdit ? `/api/admin/quiz-questions/${form.id}` : '/api/admin/quiz-questions';
      const res = await fetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as QuizQuestionRecord & { message?: string };
      if (!res.ok) throw new Error(data.message || 'Enregistrement impossible.');

      if (isEdit) {
        setQuestions(prev => prev.map(item => (item.id === data.id ? data : item)));
        setFeedback({ kind: 'ok', text: `Question #${data.id} mise à jour.` });
      } else {
        setQuestions(prev => [data, ...prev]);
        setFeedback({ kind: 'ok', text: `Question #${data.id} ajoutée à la banque QCM.` });
      }
      resetForm();
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleImport(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setFeedback({ kind: 'err', text: 'JSON invalide : vérifie la syntaxe du tableau de questions.' });
      setBusy(false);
      return;
    }

    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions))
        ? (parsed as { questions: unknown[] }).questions
        : null;
    if (!list) {
      setFeedback({ kind: 'err', text: 'Un tableau JSON de questions est attendu.' });
      setBusy(false);
      return;
    }

    try {
      const res = await fetch('/api/admin/quiz-questions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions: list }),
      });
      const data = (await res.json()) as {
        importedCount?: number;
        questions?: QuizQuestionRecord[];
        message?: string;
      };
      if (!res.ok) throw new Error(data.message || 'Import impossible.');
      if (Array.isArray(data.questions)) {
        setQuestions(prev => [...data.questions!.reverse(), ...prev]);
      }
      setImportText('');
      setShowImport(false);
      setFeedback({ kind: 'ok', text: `${data.importedCount ?? 0} question(s) importée(s) avec succès.` });
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur lors de l’import.' });
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive(q: QuizQuestionRecord) {
    setBusy(true);
    setFeedback(null);
    const nextStatut: QuizQuestionStatus = q.statut === 'en_stock' ? 'archivee' : 'en_stock';
    try {
      const res = await fetch(`/api/admin/quiz-questions/${q.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statut: nextStatut }),
      });
      const data = (await res.json()) as QuizQuestionRecord & { message?: string };
      if (!res.ok) throw new Error(data.message || 'Mise à jour impossible.');
      setQuestions(prev => prev.map(item => (item.id === data.id ? data : item)));
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(q: QuizQuestionRecord) {
    if (!window.confirm(`Supprimer définitivement la question #${q.id} ?`)) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/quiz-questions/${q.id}`, { method: 'DELETE' });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Suppression impossible.');
      setQuestions(prev => prev.filter(item => item.id !== q.id));
      if (form.id === q.id) resetForm();
      setFeedback({ kind: 'ok', text: `Question #${q.id} supprimée.` });
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="lbl">
            Grand Quiz du samedi · {isConcepteur ? 'Tes contributions QCM' : 'Catalogue complet'}
          </div>
          <h1 className="font-display m-0 mt-1.5 text-[42px] font-bold leading-none">
            BANQUE QCM
          </h1>
        </div>
        <button
          type="button"
          onClick={() => setShowImport(v => !v)}
          className="h-11 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4.5 text-[14px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635]"
        >
          {showImport ? 'Fermer l’import JSON' : 'Importer un pack JSON'}
        </button>
      </div>

      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-3 text-[13px] ${
            feedback.kind === 'ok'
              ? 'border-[#3DD68C]/40 bg-[#3DD68C]/10 text-[#3DD68C]'
              : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Summary KPIs */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card-surface p-4">
          <div className="lbl">Stock global prêt</div>
          <div className="font-display mt-2 text-[36px] font-bold leading-none text-[#3DD68C]">
            {initial.summary.totalInStock}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="lbl">Thèmes actifs</div>
          <div className="font-display mt-2 text-[36px] font-bold leading-none">
            {initial.summary.themes.filter(t => t.inStock > 0).length}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="lbl">Archivées</div>
          <div className="font-display mt-2 text-[36px] font-bold leading-none text-[#8A94A8]">
            {initial.summary.totalArchived}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="lbl">{isConcepteur ? 'Mes questions' : 'Total affiché'}</div>
          <div className="font-display mt-2 text-[36px] font-bold leading-none text-[#45C8FF]">
            {questions.length}
          </div>
        </div>
      </section>

      {showImport ? (
        <form onSubmit={handleImport} className="card-live flex flex-col gap-3.5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-[15px] font-semibold">Import JSON en lot (max 200 questions)</h2>
            <button
              type="button"
              onClick={() => setImportText(IMPORT_EXAMPLE)}
              className="text-[12px] font-semibold text-[#45C8FF] hover:underline"
            >
              Insérer un exemple
            </button>
          </div>
          <p className="m-0 text-[13px] text-[#A3ADBF]">
            Colle un tableau JSON d’objets avec <code className="font-mono-code text-[#E8ECF4]">theme</code>,{' '}
            <code className="font-mono-code text-[#E8ECF4]">question</code>,{' '}
            <code className="font-mono-code text-[#E8ECF4]">choices</code> (4 chaînes) et{' '}
            <code className="font-mono-code text-[#E8ECF4]">correct_index</code> (0 à 3).
          </p>
          <textarea
            rows={7}
            value={importText}
            onChange={e => setImportText(e.target.value)}
            placeholder={IMPORT_EXAMPLE}
            className="font-mono-code w-full rounded-xl border border-[#2E3849] bg-[#0A0D14] p-3.5 text-[13px] text-[#E8ECF4]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="h-10 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[13px] font-semibold text-[#E8ECF4]"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={busy || !importText.trim()}
              className="h-10 rounded-[10px] bg-[#45C8FF] px-5 text-[13px] font-semibold text-[#04121A] disabled:opacity-50"
            >
              Importer le pack
            </button>
          </div>
        </form>
      ) : null}

      {/* Create / Edit form */}
      <form onSubmit={handleSubmitQuestion} className="card-surface flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold">
            {form.id !== null ? `Modifier la question #${form.id}` : 'Ajouter une question QCM'}
          </h2>
          {form.id !== null ? (
            <button
              type="button"
              onClick={resetForm}
              className="text-[12px] font-semibold text-[#A3ADBF] hover:text-[#E8ECF4]"
            >
              Annuler la modification
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor="q-theme" className="text-[12px] font-semibold text-[#A3ADBF]">
              Thème
            </label>
            <input
              id="q-theme"
              list="quiz-themes-list"
              required
              maxLength={60}
              value={form.theme}
              onChange={e => setForm(f => ({ ...f, theme: e.target.value }))}
              placeholder="ex. Culture générale, Jeux vidéo, Cinéma…"
              className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4]"
            />
            <datalist id="quiz-themes-list">
              {availableThemes.map(t => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="q-statut" className="text-[12px] font-semibold text-[#A3ADBF]">
              Statut
            </label>
            <select
              id="q-statut"
              value={form.statut}
              onChange={e => setForm(f => ({ ...f, statut: e.target.value as QuizQuestionStatus }))}
              className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[14px] text-[#E8ECF4]"
            >
              <option value="en_stock">En stock (active)</option>
              <option value="archivee">Archivée</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="q-text" className="text-[12px] font-semibold text-[#A3ADBF]">
            Question
          </label>
          <textarea
            id="q-text"
            required
            rows={2}
            maxLength={500}
            value={form.question}
            onChange={e => setForm(f => ({ ...f, question: e.target.value }))}
            placeholder="Saisis l'intitulé de la question…"
            className="rounded-[10px] border border-[#2E3849] bg-[#0A0D14] p-3 text-[14px] text-[#E8ECF4]"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {LETTERS.map((letter, idx) => (
            <div key={letter} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor={`q-choice-${idx}`} className="text-[12px] font-semibold text-[#A3ADBF]">
                  Choix {letter}
                </label>
                <label className="flex items-center gap-1.5 text-[12px] font-semibold text-[#3DD68C]">
                  <input
                    type="radio"
                    name="correct_index"
                    checked={form.correct_index === idx}
                    onChange={() => setForm(f => ({ ...f, correct_index: idx }))}
                    className="accent-[#3DD68C]"
                  />
                  Bonne réponse
                </label>
              </div>
              <input
                id={`q-choice-${idx}`}
                required
                maxLength={200}
                value={form.choices[idx]}
                onChange={e => {
                  const val = e.target.value;
                  setForm(prev => {
                    const nextChoices: [string, string, string, string] = [...prev.choices];
                    nextChoices[idx] = val;
                    return { ...prev, choices: nextChoices };
                  });
                }}
                placeholder={`Réponse ${letter}`}
                className={`h-11 rounded-[10px] border bg-[#0A0D14] px-3.5 text-[14px] text-[#E8ECF4] ${
                  form.correct_index === idx ? 'border-[#3DD68C]/60' : 'border-[#2E3849]'
                }`}
              />
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="h-11 rounded-[10px] bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] hover:opacity-90 disabled:opacity-50"
          >
            {form.id !== null ? 'Mettre à jour' : 'Ajouter la question'}
          </button>
        </div>
      </form>

      {/* Filter + Questions list */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232B3A] px-5 py-4">
          <h2 className="m-0 text-[15px] font-semibold">
            {isConcepteur ? 'Mes questions QCM' : 'Questions enregistrées'} ({filteredQuestions.length})
          </h2>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filtrer par thème"
              value={filterTheme}
              onChange={e => setFilterTheme(e.target.value)}
              className="h-9 rounded-lg border border-[#2E3849] bg-[#0A0D14] px-2.5 text-[13px] text-[#E8ECF4]"
            >
              <option value="all">Tous les thèmes</option>
              {availableThemes.map(t => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <select
              aria-label="Filtrer par statut"
              value={filterStatut}
              onChange={e => setFilterStatut(e.target.value)}
              className="h-9 rounded-lg border border-[#2E3849] bg-[#0A0D14] px-2.5 text-[13px] text-[#E8ECF4]"
            >
              <option value="all">Tous les statuts</option>
              <option value="en_stock">En stock</option>
              <option value="archivee">Archivées</option>
            </select>
          </div>
        </div>

        {filteredQuestions.length === 0 ? (
          <div className="px-5 py-10 text-center text-[14px] text-[#8A94A8]">
            Aucune question QCM pour ce filtre. Ajoute une question ou importe un pack JSON ci-dessus.
          </div>
        ) : (
          <ul className="m-0 list-none divide-y divide-[#1A202C] p-0">
            {filteredQuestions.map(q => (
              <li key={q.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-code text-[12px] text-[#8A94A8]">#{q.id}</span>
                    <span className="rounded-full bg-[#45C8FF]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#45C8FF]">
                      {q.theme}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        q.statut === 'en_stock'
                          ? 'bg-[#3DD68C]/12 text-[#3DD68C]'
                          : 'bg-[#171D29] text-[#8A94A8]'
                      }`}
                    >
                      {q.statut === 'en_stock' ? 'En stock' : 'Archivée'}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[15px] font-semibold text-[#E8ECF4]">{q.question}</div>
                  <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {q.choices.map((c, idx) => (
                      <div
                        key={idx}
                        className={`rounded-lg border px-2.5 py-1.5 text-[12px] ${
                          idx === q.correct_index
                            ? 'border-[#3DD68C]/40 bg-[#3DD68C]/8 font-semibold text-[#3DD68C]'
                            : 'border-[#1A202C] bg-[#0D1119] text-[#A3ADBF]'
                        }`}
                      >
                        <strong className="font-mono-code mr-1.5">{LETTERS[idx]}.</strong>
                        {c}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => startEdit(q)}
                    className="h-8 rounded-lg border border-[#2E3849] bg-[#171D29] px-3 text-[12px] font-semibold text-[#E8ECF4] hover:bg-[#1E2635]"
                  >
                    Modifier
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleArchive(q)}
                    className="h-8 rounded-lg border border-[#2E3849] bg-[#171D29] px-3 text-[12px] font-semibold text-[#A3ADBF] hover:text-[#E8ECF4]"
                  >
                    {q.statut === 'en_stock' ? 'Archiver' : 'Remettre en stock'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(q)}
                    className="h-8 rounded-lg border border-[#6A3030] bg-[#160E10] px-3 text-[12px] font-semibold text-[#FF8A8A]"
                  >
                    Supprimer
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
