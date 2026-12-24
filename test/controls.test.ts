// The mouse wheel, the touchpad and the keys on the diagram.

import { describe, expect, it } from 'vitest';
import { boxBeside } from '../src/web/diagram/geometry';
import { doublings, isStep } from '../src/web/diagram/wheel';
import { keyAction } from '../src/web/keys';

describe('scrolling', () => {
  const at = (deltaY: number, wheelDeltaY: number, deltaMode = 0) => ({
    deltaY,
    wheelDeltaY,
    deltaMode,
  });
  // As the browsers' sources make them from what the system reports.
  const steps = {
    'Chrome on Windows': at(100, -120),
    'Chrome on a Mac, turned slowly': at(4.000244140625, -120),
    'Chrome on a Mac, turned fast': at(116.00732421875, -360),
    'Safari, turned slowly': at(4.000244140625, -12),
    Firefox: at(3, -120, 1),
  };
  const smooth = {
    'a touchpad on a Mac': at(2, -6),
    'a flick on a Mac': at(40, -120),
    'a touchpad on Windows': at(12.5, -15),
    'a mouse wheel made smooth on a Mac': at(9, -27),
  };

  it.each(Object.entries(steps))('zooms by one step: %s', (_, e) => {
    expect(isStep(e)).toBe(true);
    expect(doublings(e)).toBe(-1 / 4);
    expect(doublings({ ...e, deltaY: -e.deltaY, wheelDeltaY: -e.wheelDeltaY })).toBe(1 / 4);
  });

  it.each(Object.entries(smooth))('zooms as far as it scrolls: %s', (_, e) => {
    expect(isStep(e)).toBe(false);
    expect(doublings(e)).toBe(-e.deltaY / 400);
  });
});

describe('keys', () => {
  const press = (key: string, mod: Partial<KeyboardEvent> = {}) =>
    keyAction({
      key,
      code: '',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mod,
    });

  it('zooms and undoes with Command or Control', () => {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      expect(press('=', mod)).toBe('zoomIn');
      expect(press('+', { ...mod, shiftKey: true })).toBe('zoomIn');
      expect(press(';', mod)).toBe('zoomIn'); // "+" of a Japanese keyboard, without Shift
      expect(press('-', mod)).toBe('zoomOut');
      expect(press('0', mod)).toBe('zoomReset');
      expect(press('z', mod)).toBe('undo');
      expect(press('Z', { ...mod, shiftKey: true })).toBe('redo');
      for (const key of ['c', 't', 'a', 'Enter', 'Backspace', 'ArrowLeft'])
        expect(press(key, mod)).toBeNull();
    }
  });

  it('acts on what is chosen without them', () => {
    expect(press('Enter')).toBe('edit');
    expect(press('Enter', { shiftKey: true })).toBe('addColumn');
    expect(press('Backspace')).toBe('delete');
    expect(press('ArrowDown')).toBe('down');
    expect(press('ArrowDown', { shiftKey: true })).toBe('move-down');
    expect(press('!', { shiftKey: true, code: 'Digit1' })).toBe('fit');
    expect(press('?', { shiftKey: true })).toBe('help');
    expect(press('1')).toBeNull();
    expect(press('T', { shiftKey: true })).toBeNull();
    expect(press('c', { altKey: true })).toBeNull();
  });
});

describe('boxBeside', () => {
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 100 });
  const boxes = { a: box(0, 0), right: box(300, 40), far: box(200, 400), below: box(20, 300) };

  it('is the nearest box on that side', () => {
    expect(boxBeside(boxes, 'a', 'right')).toBe('right');
    expect(boxBeside(boxes, 'a', 'down')).toBe('below');
    expect(boxBeside(boxes, 'right', 'left')).toBe('a');
    expect(boxBeside(boxes, 'far', 'left')).toBe('below');
    expect(boxBeside(boxes, 'a', 'left')).toBeNull();
    expect(boxBeside(boxes, 'gone', 'left')).toBeNull();
  });
});
