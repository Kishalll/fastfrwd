Memory in C

A C program asks for memory while it runs with malloc and calloc. Both return a pointer to the block, or NULL when there is no room left. Always check for NULL before using it.

You hand memory back yourself by calling free with the same pointer. Call it once for every malloc. Forgetting it leaks memory, and calling it twice breaks the program.

After you free a block, set the pointer to NULL. A pointer to memory you already gave back is called a dangling pointer. C has no destructors and nothing cleans up behind you, so write the free at the same time as the malloc.
