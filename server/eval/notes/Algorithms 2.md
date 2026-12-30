Fast sorts

Merge sort and heap sort run in O(n log n) even in the worst case. Doubling the list makes them only a little more than twice as slow. Merge sort needs a second array of the same size, heap sort does not.

Quicksort is also O(n log n) on average and is often the fastest in practice. A bad choice of pivot makes it much slower, so pick the pivot at random.
