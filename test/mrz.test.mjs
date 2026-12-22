import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDigit, readLine1, readLine2, readFrame, Reader } from '../public/mrz.js';

const L1 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const L2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10'; // the ICAO 9303 specimen
const at = (text, x, confidence = 99) => ({ text, confidence, x0: x - 9, x1: x + 9, y0: 40, y1: 72 });
const line = (s, x0 = 50, pitch = 26) => [...s].map((text, i) => at(text, x0 + i * pitch));

// Build a valid line 2
const make = (number, nat, birth, sex = 'M', expiry = '300101') => {
  const part = s => s + checkDigit(s), a = part(number.padEnd(9, '<')), b = part(birth), c = part(expiry) + '<'.repeat(15);
  return a + nat.padEnd(3, '<') + b + sex + c + checkDigit(a + b + c);
};

test('reads the ICAO specimen', () => {
  assert.equal(checkDigit('L898902C3'), '6');
  assert.deepEqual(readLine2(L2), { number: 'L898902C3', nationality: 'UTO', birthDate: '1974-08-12', sex: 'F', expiryDate: '2012-04-15' });
  assert.deepEqual(readLine1(L1), { issuer: 'UTO', surname: 'ERIKSSON', given: 'ANNA MARIA' });
});
test('one wrong character in the number or a date is refused', () => {
  for (const i of [0, 1, 4, 8, 13, 17, 21, 26]) {
    const bad = L2.slice(0, i) + (L2[i] === '7' ? '1' : '7') + L2.slice(i + 1);
    assert.equal(readLine2(bad), null, bad);
  }
});
test('look-alikes are fixed only where the format or the check digit is certain', () => {
  assert.equal(readLine2('L898902C36UT074O8I22F12O4I59ZE184226B<<<<<IO')?.birthDate, '1974-08-12');
  assert.equal(readLine2('L8989O2C36UTO7408122F1204159ZE184226B<<<<<10')?.number, 'L898902C3');
  assert.equal(readLine2('LB98902C36UTO7408122F1204159ZE184226B<<<<<10'), null);
  assert.equal(readLine2(make('123456780', 'GBR', '800101').replace('123456780', 'I2345G78O'))?.number, '123456780');
});
test('German passports use a one-letter country code', () => {
  assert.equal(readLine1('P<D<<MUSTERMANN<<ERIKA<<<<<<<<<<<<<<<<<<<<<<').issuer, 'DEU');
  assert.equal(readLine2(make('C01X00T47', 'D', '640812')).nationality, 'DEU');
});
test('birth years land in the right century', () => {
  assert.equal(readLine2(make('12345678', 'IRL', '300101')).birthDate, '1930-01-01');
  assert.equal(readLine2(make('12345678', 'IRL', '050101')).birthDate, '2005-01-01');
});
test('names: noise in the filler is dropped, digits become letters', () => {
  assert.deepEqual(readLine1('P<GBRSMITH<J0NES<<JACK<<<<<<<K<<<<<C<<<<<<<<'), { issuer: 'GBR', surname: 'SMITH JONES', given: 'JACK' });
});
test('a character read twice is dropped by its position', () => {
  const two = line(L2); two.splice(13, 0, at('0', 50 + 26 * 12 + 7, 91));
  assert.equal(readFrame([line(L1), two]).two.number, 'L898902C3');
});
test('skipped fillers and stray marks at the edges do no harm', () => {
  const two = line(L2).filter((_, i) => i !== 38 && i !== 40);
  const noisy = [at('E', -40, 80), ...two, at('J', 1310, 80)];
  const { one, two: t } = readFrame([line('TESTOFFICE'), [at('0', -38, 90), ...line(L1)], noisy]);
  assert.equal(one.surname, 'ERIKSSON'); assert.equal(t.number, 'L898902C3');
});
test('reports where the name and number are', () => {
  const { nameBox, numberBox } = readFrame([line(L1), line(L2)]);
  assert.deepEqual([numberBox.x0, numberBox.x1], [41, 50 + 26 * 8 + 9]);
  assert.deepEqual([nameBox.x0, nameBox.x1], [50 + 26 * 5 - 9, 50 + 26 * 24 + 9]); // ERIKSSON<<ANNA<MARIA
});
test('line 2 must start where line 1 starts', () => {
  assert.equal(readFrame([line(L1), line(L2, 50 + 26 * 2)]).two, null);
});
test('two frames have to agree', () => {
  const r = new Reader(), f = readFrame([line(L1), line(L2)]);
  r.add(f); assert.equal(r.best(), null);
  r.add(f); assert.equal(r.best().surname, 'ERIKSSON');
});
test('line 2 alone will do when asked for, line 1 alone never does', () => {
  const r = new Reader(); r.add(readFrame([line(L2)]));
  assert.equal(r.best(1), null); assert.equal(r.best(1, true).number, 'L898902C3');
  const names = new Reader(); names.add(readFrame([line(L1)])); assert.equal(names.best(1, true), null);
});
test('ordinary text is not mistaken for a name', () => {
  assert.equal(readLine1('PSUSADOLORSITAMETCONSECTETURADIPISCINGELITSE'), null);
  assert.equal(readLine1('PSUSA1234567890<<<<<<<<<<<<<<<<<<<<<<<<<<<<<'), null);
});
