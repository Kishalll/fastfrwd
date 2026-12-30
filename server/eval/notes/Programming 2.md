Memory in C++

C++ creates objects on the heap with new, which also runs the constructor. You release them with delete, or with delete[] for an array. Mixing them up is undefined behaviour.

Modern C++ code rarely writes delete by hand. A unique_ptr owns one object and releases it when it goes out of scope. A shared_ptr counts its owners and releases the object when the last one is gone.

This idea is called RAII: the destructor gives back what the constructor took. Do not use malloc for C++ objects, because it never runs the constructor.
