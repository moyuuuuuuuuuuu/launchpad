#include "AudioDriver.cpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main() {
    Loopback loop;
    aspl::ClientInfo info; info.ClientID=7;
    auto first=loop.OnAddClient(info); info.ClientID=8; auto second=loop.OnAddClient(info);
    std::array<float,2048> source{},one{},two{};
    for(size_t i=0;i<source.size();i++)source[i]=std::sin(float(i)*0.01f)*0.2f;
    loop.OnReadClientInput(first,nullptr,0,0,one.data(),sizeof(one));
    loop.OnReadClientInput(second,nullptr,0,0,two.data(),sizeof(two));
    assert(std::all_of(one.begin(),one.end(),[](float x){return x==0;}));
    loop.OnWriteMixedOutput(nullptr,0,0,source.data(),sizeof(source));
    loop.OnReadClientInput(first,nullptr,0,0,one.data(),sizeof(one));
    loop.OnReadClientInput(second,nullptr,0,0,two.data(),sizeof(two));
    assert(one==source&&two==source);
    loop.OnReadClientInput(first,nullptr,0,0,one.data(),sizeof(one));
    assert(std::all_of(one.begin(),one.end(),[](float x){return x==0;}));
    auto context=std::make_shared<aspl::Context>();
    auto mute=std::make_shared<aspl::MuteControl>(context);
    mute->SetIsMuted(true); one=source; mute->ApplyProcessing(one.data(),1024,2);
    assert(std::all_of(one.begin(),one.end(),[](float x){return x==0;}));
    mute->SetIsMuted(false); one=source; mute->ApplyProcessing(one.data(),1024,2); assert(one==source);
    std::cout<<"Native loopback, independent readers, underrun silence and mute processing passed.\n";
}
