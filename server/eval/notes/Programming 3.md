Memory in C#

In C# you create objects with new but you never release them yourself. The garbage collector finds objects that nothing points to any more and reclaims their memory. It works in generations, because most objects die young.

What it does not handle quickly are files, sockets and database connections. Classes that hold those implement IDisposable, and a using block calls Dispose for you at the end, even after an exception.

C# also has structs, which are values and usually live on the stack.
