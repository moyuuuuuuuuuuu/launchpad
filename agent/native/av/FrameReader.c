#include "FrameReader.h"
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <mach/mach_time.h>
typedef struct {uint32_t magic,width,height,stride;_Atomic(uint64_t) sequence;uint64_t timestamp;uint8_t padding[32];} Header;
typedef struct {int fd;void* memory;mach_timebase_info_data_t timebase;} Reader;
void* lpFrameOpen(const char* path){
    int fd=open(path,O_RDONLY|O_NOFOLLOW);if(fd<0)return NULL;struct stat st;
    if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_size!=64+1280*720*4){close(fd);return NULL;}
    void* memory=mmap(NULL,64+1280*720*4,PROT_READ,MAP_SHARED,fd,0);if(memory==MAP_FAILED){close(fd);return NULL;}
    Reader* r=calloc(1,sizeof(Reader));if(!r){munmap(memory,64+1280*720*4);close(fd);return NULL;}r->fd=fd;r->memory=memory;mach_timebase_info(&r->timebase);return r;
}
int lpFrameRead(void* reader,uint8_t* pixels,size_t stride){
    if(!reader||stride<5120)return 0;Reader* r=reader;Header* h=r->memory;
    uint64_t sequence=atomic_load_explicit(&h->sequence,memory_order_acquire);
    uint64_t now=mach_absolute_time()*r->timebase.numer/r->timebase.denom;
    if((sequence&1)||h->magic!=0x4C504356||h->width!=1280||h->height!=720||h->stride!=5120||!h->timestamp||now<h->timestamp||now-h->timestamp>1000000000)return 0;
    for(size_t y=0;y<720;y++)memcpy(pixels+y*stride,(uint8_t*)r->memory+64+y*5120,5120);
    atomic_thread_fence(memory_order_acquire);
    return sequence==atomic_load_explicit(&h->sequence,memory_order_acquire);
}
void lpFrameClose(void* reader){if(reader){Reader* r=reader;munmap(r->memory,64+1280*720*4);close(r->fd);free(r);}}
