import { useState } from 'react';

/** Typing the name of what is about to be destroyed: the field, and whether it matches. */
export function useConfirmByName(label: string, name: string) {
  const [typed, setTyped] = useState('');
  return {
    confirmed: typed.trim() === name,
    reset: () => setTyped(''),
    field: (
      <label className="block text-ink">
        {label} <strong className="break-words whitespace-pre-wrap">{name}</strong>
        <input
          className="field mt-1.5"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
    ),
  };
}
