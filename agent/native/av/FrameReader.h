#include <stddef.h>
#include <stdint.h>
void* lpFrameOpen(const char* path);
int lpFrameRead(void* reader, uint8_t* pixels, size_t stride);
void lpFrameClose(void* reader);
