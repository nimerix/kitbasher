/** The value a sort would put at index `k`, found by selection; reorders `a`. */
export function selectInPlace(a: Float64Array, k: number) {
  let low = 0,
    high = a.length - 1;
  // Cap partition work on a poorly ordered input.
  let budget = a.length * 12;
  while (low < high) {
    budget -= high - low + 1;
    if (budget < 0) {
      a.subarray(low, high + 1).sort();
      break;
    }
    const pivot = a[(low + high) >> 1];
    let i = low,
      j = high;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i++] = a[j];
        a[j--] = t;
      }
    }
    if (k <= j) high = j;
    else if (k >= i) low = i;
    else break;
  }
  return a[k];
}
