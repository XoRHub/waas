// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/test/render';
import { NEW_KEY_RULE } from '@/lib/keyboard';
import { KeyRemapEditor } from './KeyRemapEditor';

// The capture goes through Guacamole.Keyboard (the session's own keysym
// translation): the fake lets the test press a keysym directly.
const guac = vi.hoisted(() => {
  const keyboards: FakeKeyboard[] = [];
  class FakeKeyboard {
    onkeydown: ((keysym: number) => void) | null = null;
    reset = vi.fn();
    constructor() {
      keyboards.push(this);
    }
  }
  return { keyboards, FakeKeyboard };
});
vi.mock('guacamole-common-js', () => ({ default: { Keyboard: guac.FakeKeyboard } }));

function Harness({
  initial,
  onChange,
}: {
  initial: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  const [value, setValue] = useState(initial);
  const draft = useState(NEW_KEY_RULE);
  return (
    <KeyRemapEditor
      value={value}
      draft={draft}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

const CAPTURE = '__capture__';
const sourceSelect = () => screen.getByLabelText('Source key');
const startCapture = () => fireEvent.change(sourceSelect(), { target: { value: CAPTURE } });

describe('KeyRemapEditor', () => {
  beforeEach(() => {
    guac.keyboards.length = 0;
  });

  it('adds a rule from a preset source to the chosen target', () => {
    const onChange = vi.fn();
    render(<Harness initial={{}} onChange={onChange} />);
    expect(screen.getByText('No remapped key.')).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add rule' });
    expect(add).toBeDisabled();
    expect(sourceSelect()).toHaveValue('');

    fireEvent.change(sourceSelect(), { target: { value: '0xffe7' } });
    expect(add).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Send instead'), { target: { value: '0xffe9' } });
    fireEvent.click(add);

    expect(onChange).toHaveBeenLastCalledWith({ '0xffe7': '0xffe9' });
    expect(sourceSelect()).toHaveValue('');
    expect(add).toBeDisabled();
  });

  it('takes a character typed on a list as that key, not as a search among the names', () => {
    const onChange = vi.fn();
    render(<Harness initial={{}} onChange={onChange} />);

    // Left to the browser, "a" would select Alt_L: the event is consumed.
    expect(fireEvent.keyDown(sourceSelect(), { key: 'a' })).toBe(false);
    expect(sourceSelect()).toHaveValue('0x61');
    expect(fireEvent.keyDown(screen.getByLabelText('Send instead'), { key: 'é' })).toBe(false);
    expect(screen.getByLabelText('Send instead')).toHaveValue('0xe9');
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(onChange).toHaveBeenLastCalledWith({ '0x61': '0xe9' });

    // An existing rule's target, the same way.
    fireEvent.keyDown(screen.getByLabelText('Send instead of a'), { key: 'b' });
    expect(onChange).toHaveBeenLastCalledWith({ '0x61': '0x62' });
  });

  it('takes the character typed in the box next to a list, where an open list never hears a key', () => {
    const onChange = vi.fn();
    render(<Harness initial={{}} onChange={onChange} />);
    const box = (field: string) => screen.getByLabelText(`${field}: type a character`);

    fireEvent.change(box('Source key'), { target: { value: 'a' } });
    expect(sourceSelect()).toHaveValue('0x61');
    expect(box('Source key')).toHaveValue('a');
    // Typed over the last one, wherever the caret was.
    fireEvent.change(box('Source key'), { target: { value: 'œa' } });
    expect(sourceSelect()).toHaveValue('0x1000153');
    fireEvent.change(box('Send instead'), { target: { value: '€' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(onChange).toHaveBeenLastCalledWith({ '0x1000153': '0x10020ac' });
    // No key chosen: the box is empty again.
    expect(box('Source key')).toHaveValue('');

    fireEvent.change(box('Send instead of œ'), { target: { value: '€b' } });
    expect(onChange).toHaveBeenLastCalledWith({ '0x1000153': '0x62' });
  });

  it('waits for the end of a composition (dead key, IME) to take the character', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    const box = screen.getByLabelText('Source key: type a character');
    fireEvent.compositionStart(box);
    fireEvent.change(box, { target: { value: '^' } });
    expect(sourceSelect()).toHaveValue('');
    expect(box).toHaveValue('^');
    fireEvent.compositionEnd(box, { target: { value: 'ê' } });
    expect(sourceSelect()).toHaveValue('0xea');
    expect(box).toHaveValue('ê');
  });

  it('does not report a key that is the one already chosen (a held key repeats)', () => {
    const onChange = vi.fn();
    render(<Harness initial={{ '0xffeb': '0x62' }} onChange={onChange} />);
    // Asked again each time: the capture replaces the list for a moment.
    const target = () => screen.getByLabelText('Send instead of Super_L');

    fireEvent.keyDown(target(), { key: 'b' });
    fireEvent.change(screen.getByLabelText('Send instead of Super_L: type a character'), {
      target: { value: 'bb' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Send instead of Super_L: press the key itself' }),
    );
    act(() => guac.keyboards.at(-1)!.onkeydown!(0x62));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(target(), { key: 'c' });
    fireEvent.keyDown(target(), { key: 'c', repeat: true });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('leaves the keys that operate a list, and the shortcuts, to the browser', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    for (const init of [
      { key: 'ArrowDown' },
      { key: ' ' },
      { key: 'Enter' },
      { key: 'r', ctrlKey: true },
    ]) {
      expect(fireEvent.keyDown(sourceSelect(), init)).toBe(true);
    }
    expect(sourceSelect()).toHaveValue('');
  });

  it('offers to press the key itself next to each list, the target included', () => {
    const onChange = vi.fn();
    render(<Harness initial={{ '0xffeb': '0xffe9' }} onChange={onChange} />);
    for (const field of ['Source key', 'Send instead', 'Send instead of Super_L']) {
      expect(
        screen.getByRole('button', { name: `${field}: press the key itself` }),
      ).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Send instead: press the key itself' }));
    expect(screen.getByRole('button', { name: 'Press a key…' })).toHaveFocus();
    act(() => guac.keyboards.at(-1)!.onkeydown!(0xffbe));
    expect(screen.getByLabelText('Send instead')).toHaveValue('0xffbe');
    expect(screen.getByLabelText('Send instead')).toHaveFocus();

    fireEvent.click(
      screen.getByRole('button', { name: 'Send instead of Super_L: press the key itself' }),
    );
    act(() => guac.keyboards.at(-1)!.onkeydown!(0x7a));
    expect(onChange).toHaveBeenLastCalledWith({ '0xffeb': '0x7a' });
  });

  it('captures a key from the same field and shows it as an extra option', () => {
    const onChange = vi.fn();
    render(<Harness initial={{}} onChange={onChange} />);
    startCapture();
    expect(screen.queryByLabelText('Source key')).toBeNull();
    expect(screen.getByRole('button', { name: 'Press a key…' })).toHaveFocus();
    act(() => guac.keyboards.at(-1)!.onkeydown!(0x61));

    expect(sourceSelect()).toHaveValue('0x61');
    expect(sourceSelect()).toHaveFocus();
    expect(screen.getByRole('option', { name: 'a' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(onChange).toHaveBeenLastCalledWith({ '0x61': '0xffeb' });
  });

  it('captures a preset key without duplicating its option', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    startCapture();
    act(() => guac.keyboards.at(-1)!.onkeydown!(0xffe7));

    expect(sourceSelect()).toHaveValue('0xffe7');
    expect(
      within(sourceSelect()).getAllByRole('option', { name: 'Meta_L (Windows/Command)' }),
    ).toHaveLength(1);
  });

  it('puts the capture sentinel after the presets (ArrowDown must not start a capture)', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    const values = Array.from(sourceSelect().querySelectorAll('option'), (o) => o.value);
    expect(values[0]).toBe('');
    expect(values.at(-1)).toBe(CAPTURE);
  });

  it('cancels the capture on blur and keeps the previous source', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    fireEvent.change(sourceSelect(), { target: { value: '0xffeb' } });
    startCapture();
    fireEvent.blur(screen.getByRole('button', { name: 'Press a key…' }));

    expect(sourceSelect()).toHaveValue('0xffeb');
    expect(sourceSelect()).not.toHaveFocus();
    expect(screen.getByRole('button', { name: 'Add rule' })).toBeEnabled();
  });

  it('stops listening once a key is captured', () => {
    render(<Harness initial={{}} onChange={vi.fn()} />);
    startCapture();
    const kb = guac.keyboards.at(-1)!;
    act(() => kb.onkeydown!(0x61));

    expect(kb.onkeydown).toBeNull();
    // Releases the held key: Guacamole's auto-repeat timer would otherwise call the null handlers.
    expect(kb.reset).toHaveBeenCalled();
  });

  it('releases the capture keyboard on unmount', () => {
    const { unmount } = render(<Harness initial={{}} onChange={vi.fn()} />);
    startCapture();
    const kb = guac.keyboards.at(-1)!;
    unmount();

    expect(kb.reset).toHaveBeenCalled();
  });

  it('keeps a captured Escape from reaching window (the session menu closes on it)', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<Harness initial={{}} onChange={vi.fn()} />);
      startCapture();
      fireEvent.keyDown(screen.getByRole('button', { name: 'Press a key…' }), { key: 'Escape' });
      expect(onWindowKey).not.toHaveBeenCalled();

      act(() => guac.keyboards.at(-1)!.onkeydown!(0xff1b));
      fireEvent.keyDown(sourceSelect(), { key: 'Escape' });
      expect(onWindowKey).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('retargets and removes an existing rule', () => {
    const onChange = vi.fn();
    render(<Harness initial={{ '0xffeb': '0xffe9', '0xffe5': '0xffe3' }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Send instead of Super_L'), {
      target: { value: '0xffe7' },
    });
    expect(onChange).toHaveBeenLastCalledWith({ '0xffeb': '0xffe7', '0xffe5': '0xffe3' });

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    expect(onChange).toHaveBeenLastCalledWith({ '0xffe5': '0xffe3' });
  });
});
